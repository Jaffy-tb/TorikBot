const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { Vec3 } = require("vec3");
const order = require("../src/order");
const store = require("../src/store");
const { createRunner } = require("../src/runner");
const lib = require("../src/core-lib");
const B = lib("trade").books, CI = lib("customItems");

const ench = (type, list) => ({ type, data: { enchantments: list.map(([id, level]) => ({ id, level })) } });
const book = (id, level) => ({ name: "enchanted_book", count: 1, stackSize: 1, components: [ench("stored_enchantments", [[id, level]])] });
const enchOf = it => { const c = (it.components || []).find(x => x.type === "enchantments" || x.type === "stored_enchantments"); return c ? c.data.enchantments.map(e => [e.id, e.level]) : []; };
const rcOf = it => it?.components?.find(c => c.type === "repair_cost")?.data || 0;

function memDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  return db;
}
const mkStore = db => store.create(db, { itemName: n => String(n).toLowerCase().replace(/\s+/g, "_"), stackSize: n => /apple|totem/.test(n) ? (n.includes("totem") ? 1 : 64) : 64, isGear: n => /_(sword|helmet|chestplate|leggings|boots|pickaxe)$/.test(CI.baseOf(n)) });

// The owner: "lets not let it [combine books], lets have it just put the enchants on the sword".
test("enchant order: by default every book goes straight onto the piece, dearest first", () => {
  const books = [["unbreaking", 3], ["mending", 1], ["sharpness", 5], ["looting", 3]].map(([id, level]) => ({ id, name: id, level, rc: 0 }));
  const p = order.plan({ rc: 0 }, books, { limit: 39, bookMult: B.bookMult, points: B.pointsForLevel });
  assert.equal(p.steps.length, 4);
  assert.ok(p.steps.every(st => st.left.item && st.right.books.length === 1), "never book + book");
  const vals = p.steps.map(st => B.bookMult(books[st.right.books[0]].id) * books[st.right.books[0]].level);
  assert.deepEqual(vals, [...vals].sort((a, b) => b - a), "dearest first");
  assert.deepEqual(p.steps.map(st => st.left.books.length), [0, 1, 2, 3]);
  assert.ok(!p.merged);
  // Too many for one at a time under the limit: still one at a time (never merged), flagged.
  const many = Array.from({ length: 8 }, (_, i) => ({ id: `x${i}`, name: `x${i}`, level: 3, rc: 0 }));
  const q = order.plan({ rc: 0 }, many, { limit: 39, bookMult: () => 2, points: l => l });
  assert.ok(q.overLimit && q.steps.every(st => st.left.item));
  assert.equal(order.plan({ rc: 0 }, many, { limit: 0, bookMult: () => 2, points: l => l }).overLimit, false, "no limit: fine");
});

test("enchant order: books merged first, cheapest in XP points, limit respected", () => {
  const books = [["protection", 4], ["unbreaking", 3], ["mending", 1], ["thorns", 3]].map(([id, level]) => ({ id, name: id, level, rc: 0 }));
  const p = order.plan({ rc: 0 }, books, { limit: 39, merge: true, bookMult: B.bookMult, points: B.pointsForLevel });
  assert.equal(p.steps.length, 4, "4 books = 4 anvil steps");
  assert.ok(p.maxStep <= 39);
  // Every book is used once, and the last step puts the rest on the item.
  const used = p.steps.flatMap(s => s.right.books.concat(s.left.item ? [] : s.left.books)).sort();
  assert.deepEqual([...new Set(used)].sort(), [0, 1, 2, 3]);
  assert.ok(p.steps.at(-1).left.item);
  // One at a time onto the item costs more points than the plan.
  let rc = 0, pts = 0; for (const b of books) { const c = B.bookMult(b.id) * b.level + rc; pts += B.pointsForLevel(c); rc = rc * 2 + 1; }
  assert.ok(p.points <= pts, `${p.points} <= ${pts}`);
  assert.equal(order.plan({ rc: 0 }, books, { limit: 3, merge: true, bookMult: B.bookMult, points: B.pointsForLevel }), null, "no order under 3 levels a step");
  assert.deepEqual(order.plan({ rc: 0 }, [], {}).steps, []);
});

test("custom items: a test server: named paper / netherite, data, model number", () => {
  const rm = { name: "paper", count: 3, components: [{ type: "custom_data", data: { type: "compound", value: { PublicBukkitValues: { type: "compound", value: { "projecte:projecte_id": { type: "string", value: "red_matter" } } } } } }] };
  assert.equal(CI.keyOf(rm), "projecte:red_matter");
  const name = t => ({ type: "custom_name", data: t });
  assert.equal(CI.keyOf({ name: "paper", count: 5, components: [name({ type: "compound", value: { text: { type: "string", value: "Dark Matter" } } })] }), "projecte:dark_matter");
  assert.equal(CI.keyOf({ name: "paper", count: 5, components: [name('{"text":"","extra":[{"text":"§cRed Matter"}]}')] }), "projecte:red_matter");
  // a player's anvil rename has a repair cost
  assert.equal(CI.keyOf({ name: "paper", count: 1, components: [name("Red Matter"), { type: "repair_cost", data: 1 }] }), null);
  assert.equal(CI.keyOf({ name: "netherite_sword", count: 1, components: [name("Red Matter Sword")] }), "projecte:red_matter_sword");
  assert.equal(CI.keyOf({ name: "stone", count: 1, components: [name("Red Matter")] }), null);
  // a storage row (item_json): customName is plain text
  assert.ok(CI.matchesDesc({ name: "paper", customName: "Red Matter", components: [] }, "projecte:red_matter"));
  const sword = { name: "diamond_sword", count: 1, components: [{ type: "custom_model_data", data: { floats: [2], strings: ["2"], flags: [], colors: [] } }] };
  assert.equal(CI.keyOf(sword), null);   // a model number alone is not an identity
  assert.equal(CI.keyOf({ name: "diamond_sword", count: 1, components: [] }), null);
  assert.ok(CI.matches(rm, "projecte:red_matter") && !CI.matches(rm, "paper"));
  assert.ok(CI.matches({ name: "paper", count: 1, components: [] }, "paper"));
  assert.deepEqual(CI.basesOf("projecte:red_matter"), ["paper"]);
  assert.equal(CI.baseOf("projecte:red_matter_axe"), "netherite_axe");
  // the owner's recipes: matter head, red matter tools on dark matter sticks, dark matter on diamonds
  const cells = k => CI.tableRecipes().find(r => r.result === k).cells.map(c => `${c.slot}:${c.names[0]}`);
  assert.deepEqual(cells("projecte:red_matter_sword"), ["1:projecte:red_matter", "4:projecte:red_matter", "7:projecte:dark_matter"]);
  assert.deepEqual(cells("projecte:red_matter_pickaxe"), ["1:projecte:red_matter", "2:projecte:red_matter", "3:projecte:red_matter", "5:projecte:dark_matter", "8:projecte:dark_matter"]);
  assert.deepEqual(cells("projecte:dark_matter_shovel"), ["1:projecte:dark_matter", "4:diamond", "7:diamond"]);
  assert.equal(cells("projecte:red_matter_chestplate").length, 8);
  // the server wiki: shears, hammer, katar and morning star; unenchanted gear only as ingredients
  assert.deepEqual(cells("projecte:red_matter_hammer"), ["1:projecte:red_matter", "2:projecte:dark_matter", "3:projecte:red_matter", "5:projecte:dark_matter", "8:projecte:dark_matter"]);
  assert.deepEqual(cells("projecte:dark_matter_shears"), ["2:projecte:dark_matter", "4:projecte:dark_matter"]);
  assert.deepEqual(cells("projecte:red_matter_katar").slice(0, 5), ["1:projecte:red_matter_shears", "2:projecte:red_matter_axe", "3:projecte:red_matter_sword", "4:projecte:red_matter", "5:projecte:red_matter_hoe"]);
  assert.equal(cells("projecte:red_matter_morningstar").length, 9);
  const rmSword = (more = []) => ({ name: "netherite_sword", count: 1, components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "red_matter_sword" } } }, ...more] });
  assert.ok(CI.matches(rmSword(), "projecte:red_matter_sword"));
  assert.ok(!CI.matches(rmSword([{ type: "enchantments", data: { levels: { sharpness: 5 } } }]), "projecte:red_matter_sword"));
  assert.equal(CI.keyOf(rmSword([{ type: "enchantments", data: { levels: { sharpness: 5 } } }])), "projecte:red_matter_sword");
  // red and dark matter are never crafted
  for (const k of ["projecte:red_matter", "projecte:dark_matter"]) assert.ok(!CI.tableRecipes().some(r => r.result === k) && CI.neverCraft(k));
  assert.ok(!CI.tableRecipes().some(r => r.cells.some(c => /coal|fuel/.test(c.names[0]))));
  // the owner's real items are Oraxen ones (his NBT): paper, oraxen:id, item_model, gradient item_name
  const letters = w => [...w].map(ch => ({ color: "#8F5BD6", text: ch }));
  const oraxen = (id, label) => ({ name: "paper", count: 2, components: [
    { type: "item_name", data: { extra: [{ extra: letters(label), text: "" }], text: "" } },
    { type: "lore", data: [{ color: "gray", text: "Condensed out of everything else.", italic: 0 }] },
    { type: "item_model", data: `oraxen:${id}` },
    { type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": id } } }] });
  assert.equal(CI.keyOf(oraxen("dark_matter", "Dark Matter")), "projecte:dark_matter");
  assert.equal(CI.keyOf(oraxen("red_matter", "Red Matter")), "projecte:red_matter");
  // network NBT form of the same, data only in item_model, and only in the name
  const nbt = { type: "compound", value: { PublicBukkitValues: { type: "compound", value: { "oraxen:id": { type: "string", value: "red_matter" } } } } };
  assert.equal(CI.keyOf({ name: "paper", count: 1, components: [{ type: "custom_data", data: nbt }] }), "projecte:red_matter");
  assert.equal(CI.keyOf({ name: "paper", count: 1, components: [{ type: "item_model", data: "oraxen:dark_matter" }] }), "projecte:dark_matter");
  const nameOnly = oraxen("x", "Dark Matter"); nameOnly.components = nameOnly.components.filter(c => c.type === "item_name");
  assert.equal(CI.keyOf(nameOnly), "projecte:dark_matter");
  assert.ok(CI.matchesDesc({ name: "paper", customName: null, components: oraxen("red_matter", "Red Matter").components }, "projecte:red_matter"));
  // a crafted piece that isn't recognised is learned
  const odd = { name: "netherite_hoe", count: 1, components: [name("RM Hoe")] };
  assert.equal(CI.keyOf(odd), null);
  assert.ok(CI.learn("projecte:red_matter_hoe", odd));
  assert.equal(CI.keyOf({ ...odd }), "projecte:red_matter_hoe");
});

test("store: presets, kits fit a shulker box, orders keep a copy", () => {
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Chest", item: "diamond_chestplate", enchants: [{ name: "Protection IV", level: 4 }, { name: "Mending", level: 1 }] });
  assert.deepEqual(g.enchants, [{ name: "Protection", level: 4 }, { name: "Mending", level: 1 }]);
  assert.throws(() => s.saveGear({ name: "x", item: "cobblestone" }), /isn't armour/);
  assert.throws(() => s.saveGear({ name: "x", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }, { name: "sharpness", level: 4 }] }), /twice/);
  const rs = s.saveGear({ name: "RM sword", item: "projecte:red_matter_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  assert.equal(rs.item, "projecte:red_matter_sword");
  assert.throws(() => s.saveKit({ name: "Big", gear: [{ gearId: g.id, count: 20 }], extras: [{ item: "totem_of_undying", count: 8 }] }), /28 slots/);
  const k = s.saveKit({ name: "PvP", gear: [{ gearId: g.id, count: 1 }, { gearId: rs.id }], extras: [{ item: "golden_apple", count: 64 }, { item: "totem_of_undying", count: 3 }] });
  assert.equal(s.slotsOf(k), 6);
  assert.throws(() => s.removeGear(g.id), /PvP/);
  // The owner: "TorikBot is stopping instead of cancelling the order can u just pick it back up".
  const fo = s.addOrder({ type: "gear", ref: g.id });
  s.updateOrder(fo.id, { status: "failed", message: "TorikBot is stopping", wip: ["diamond_chestplate|protection:4"] });
  const fo2 = s.addOrder({ type: "gear", ref: g.id });
  s.updateOrder(fo2.id, { status: "failed", message: "couldn't take a Mending book" });
  assert.equal(s.recoverInterrupted(), 1);
  assert.equal(s.orders().find(x => x.id === fo.id).status, "queued");
  assert.deepEqual(s.orders().find(x => x.id === fo.id).wip, ["diamond_chestplate|protection:4"], "keeps its work");
  assert.equal(s.orders().find(x => x.id === fo2.id).status, "failed");
  s.removeOrder(fo.id); s.removeOrder(fo2.id);
  assert.equal(s.config().bookFirst, "chest");
  assert.equal(s.setConfig({ bookFirst: "storage" }).bookFirst, "storage");
  assert.throws(() => s.setConfig({ bookFirst: "villager" }), /chest or storage/);
  const o = s.addOrder({ type: "kit", ref: k.id, count: 2 });
  s.saveGear({ id: g.id, name: "Chest", item: "diamond_chestplate", enchants: [] });
  assert.equal(s.orders()[0].snapshot.gearPresets[0].enchants.length, 2, "the order keeps the preset as it was");
  assert.equal(s.nextOrder().id, o.id);
});

// ---- A fake bot at an anvil that merges any two items (union of enchantments) ----
function fakeBot({ level = 0, items = [], anvilAt = new Vec3(5, 64, 0), refuse = () => false } = {}) {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entity = { position: new Vec3(0.5, 64, 0.5) };
  bot.experience = { level };
  bot.registry = { itemsByName: { diamond_sword: { displayName: "Diamond Sword", stackSize: 1 } }, foodsByName: {}, blocksByName: {} };
  bot.supportFeature = () => false;
  const inv = new Array(46).fill(null);
  items.forEach((it, i) => { inv[9 + i] = { stackSize: 1, count: 1, components: [], ...it, slot: 9 + i }; });
  bot.inventory = { slots: inv, items: () => inv.filter((x, i) => x && i >= 9 && i <= 44) };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = q => { bot.quickBarSlot = q; };
  bot.blockAt = p => { const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); const name = q.equals(anvilAt) ? "anvil" : q.y < 64 ? "stone" : "air"; return { name, position: q, boundingBox: name === "air" ? "empty" : "block", getProperties: () => ({}) }; };
  bot.lookAt = async () => {}; bot.clearControlStates = () => {};
  bot.pathfinder = { setGoal() {}, goto: async g => { bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 1.5); } };
  bot.stats = { steps: [] };
  let price = 0;
  function recompute(w) {
    const [a, b] = [w.slots[0], w.slots[1]]; w.slots[2] = null; price = 0;
    if (a && b && !refuse(a, b)) {
      const right = enchOf(b);
      price = right.reduce((n, [id, lv]) => n + B.bookMult(id) * lv, 0) + rcOf(a) + rcOf(b);
      const all = [...enchOf(a), ...right];
      const type = a.name === "enchanted_book" ? "stored_enchantments" : "enchantments";
      w.slots[2] = { ...a, slot: 2, components: [...(a.components || []).filter(c => !["enchantments", "stored_enchantments", "repair_cost"].includes(c.type)), ench(type, all), { type: "repair_cost", data: Math.max(rcOf(a), rcOf(b)) * 2 + 1 }] };
    }
    setTimeout(() => bot._client.emit("craft_progress_bar", { windowId: w.id, property: 0, value: price }), 5);
  }
  bot.openBlock = async () => {
    const w = { id: 3, type: "minecraft:anvil", slots: new Array(39).fill(null), inventoryStart: 3, inventoryEnd: 39, selectedItem: null };
    for (let s = 9; s <= 44; s++) w.slots[s - 6] = inv[s] ? { ...inv[s], slot: s - 6 } : null;
    bot.currentWindow = w; return w;
  };
  bot.openContainer = bot.openBlock;
  bot.closeWindow = w => {
    for (const s of [0, 1]) if (w.slots[s]) { const e = w.slots.findIndex((x, i) => i >= 3 && !x); w.slots[e] = { ...w.slots[s], slot: e }; w.slots[s] = null; }
    for (let s = 3; s < 39; s++) inv[s + 6] = w.slots[s] ? { ...w.slots[s], slot: s + 6 } : null;
    bot.currentWindow = null;
  };
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow; if (!w || mode !== 1) throw new Error("shift-clicks only");
    const it = w.slots[slot]; if (!it) return;
    if (slot >= 3) { const e = [0, 1].find(s => !w.slots[s]); if (e === undefined) return; w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; recompute(w); return; }
    const e = w.slots.findIndex((x, i) => i >= 3 && !x);
    if (slot === 2) { if (bot.experience.level < price) return; w.slots[e] = { ...it, slot: e }; w.slots[0] = w.slots[1] = w.slots[2] = null; bot.experience.level -= price; bot.stats.steps.push(price); return; }
    w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; recompute(w);
  };
  bot.equip = async () => {};
  return bot;
}
const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
const sharedFor = (bot, extra = {}) => ({
  anvil: { config: () => ({ anvil: { x: 5, y: 64, z: 0 } }), borrow: () => ({ release() {} }) },
  xpfarm: { ready: () => null, farmTo: (id, lv) => ({ done: Promise.resolve().then(() => { bot.experience.level = Math.max(bot.experience.level, lv); }), stop() {} }) },
  ...extra
});

test("runner: puts the books on in the planned order and leaves the bot's own sword alone", async () => {
  const own = { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 5]])] };
  const bot = fakeBot({ items: [own, { name: "diamond_sword" }, book("sharpness", 5), book("unbreaking", 3), book("mending", 1), book("looting", 3)] });
  const db = memDb(), s = mkStore(db);
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }, { name: "Unbreaking", level: 3 }, { name: "Mending", level: 1 }, { name: "Looting", level: 3 }] });
  const o = s.addOrder({ type: "gear", ref: g.id });
  const active = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, online: () => true, shared: () => sharedFor(bot), napScale: 0.01 });
  s.updateOrder(o.id, { status: "done" });   // keep the loop idle
  active.start();
  const res = await active._enchant(s.orders()[0], g);
  active.stop();
  assert.deepEqual(res, { done: true });
  const swords = bot.inventory.items().filter(i => i.name === "diamond_sword");
  const sets = swords.map(i => enchOf(i).map(e => e.join(":")).sort().join(","));
  assert.ok(sets.includes("sharpness:5"), "own sword unchanged");
  assert.ok(sets.includes("looting:3,mending:1,sharpness:5,unbreaking:3"), `kit sword finished: ${sets}`);
  assert.equal(bot.inventory.items().filter(i => i.name === "enchanted_book").length, 0, "all books used");
  assert.equal(bot.stats.steps.length, 4);
  assert.ok(s.orders()[0].wip.length === 1, "the order records its sword");
});

test("runner: survey asks crafting for gear and the Auto anvil for books", () => {
  const bot = fakeBot({});
  const db = memDb(), s = mkStore(db);
  const g = s.saveGear({ name: "RM sword", item: "projecte:red_matter_sword", enchants: [{ name: "Sharpness", level: 7 }, { name: "Mending", level: 1 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const asked = [];
  const sh = sharedFor(bot, {
    crafting: { request: (item, n, o) => { asked.push(["craft", item, n, o.requester]); return { id: 11 }; }, orderStatus: () => ({ status: "queued", made: 0, count: 1 }) },
    anvil: { config: () => ({}), borrow: () => null, running: () => true, request: (name, lv, n, o) => { asked.push(["book", name, lv, n, o.requester]); return { id: 5 }; }, orderStatus: () => ({ status: "waiting", message: "short" }) }
  });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  const sv = r._survey(s.orders()[0]);
  assert.equal(sv.ready, false);
  assert.deepEqual(asked, [["craft", "projecte:red_matter_sword", 1, "kits"], ["book", "Sharpness", 7, 1, "Kits"]]);
  assert.ok(sv.why.some(w => /Mending book/.test(w)), "level I books nobody makes are reported");
  // Asked once: the open requests are reused.
  r._survey(s.orders()[0]);
  assert.equal(asked.length, 2);
});

// The owner: "1 Critical I book missing (the librarian job buys more)" with a full Critical chest.
// Books any bot saw in an enchantment chest count; with no record, the librarian's fill does.
test("runner: books in the librarian's enchantment chest count", () => {
  const bot = fakeBot({});
  const db = memDb(), s = mkStore(db);
  const g = s.saveGear({ name: "Bot sword", item: "diamond_sword", enchants: [{ name: "Critical", level: 1 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const sh = sharedFor(bot, { crafting: { request: () => ({ id: 1 }), orderStatus: () => ({ status: "queued", made: 0, count: 1 }) }, anvil: { config: () => ({}), borrow: () => null, running: () => true } });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  const missing = () => r._survey(s.orders()[0]).why.filter(w => /Critical book/.test(w)).length;
  assert.equal(missing(), 1);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("librarian_fill", JSON.stringify({ critical: { name: "Critical", used: 27, slots: 27 } }));
  assert.equal(missing(), 0, "the librarian's full chest counts");
  s.setBookChest("critical", { name: "Critical", books: ["critical:1", "critical:1"], at: Date.now() });
  assert.equal(missing(), 0);
  s.setBookChest("critical", { name: "Critical", books: [], at: Date.now() });
  assert.equal(missing(), 1, "a bot saw it empty");
});

// The owner: "no room in the inventory for the Bot Sword and its books (0 free) ... make it not do that".
// What it may put in the dumpchest to make room: never gear, food, totems, anvils, shulkers or
// the order's books and extras.
test("runner: makes room by emptying only what the order doesn't need", () => {
  const bot = fakeBot({});
  bot.registry.foodsByName = { bread: {} };
  const db = memDb(), s = mkStore(db);
  const g = s.saveGear({ name: "Bot sword", item: "diamond_sword", enchants: [{ name: "Critical", level: 1 }] });
  const k = s.saveKit({ name: "K", gear: [{ gearId: g.id, count: 1 }], extras: [{ item: "golden_apple", count: 8 }] });
  s.addOrder({ type: "kit", ref: k.id });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot) });
  const spare = r._spare(s.orders()[0]);
  for (const n of ["rotten_flesh", "cobblestone", "paper", "string"]) assert.ok(spare({ name: n, count: 64 }), n);
  for (const n of ["diamond_sword", "netherite_pickaxe", "bread", "totem_of_undying", "anvil", "shulker_box", "golden_apple", "elytra"]) assert.ok(!spare({ name: n, count: 1 }), n);
  assert.ok(!spare(book("critical", 1)), "the order's book stays");
  assert.ok(spare(book("thorns", 3)), "another book goes back");
});

// The owner: "see if there are any partial swords/tools/armor that has been made, then he can take
// those and finish them". A started sword in storage counts as the gear, and only the
// enchantments it lacks are asked for.
test("runner: a started piece in storage is used, only its missing books are asked for", () => {
  const bot = fakeBot({});
  const db = memDb(), s = mkStore(db);
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, name TEXT, detected_name TEXT, role TEXT, enabled INT)");
  db.exec("CREATE TABLE chest_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.prepare("INSERT INTO chests VALUES(1,0,64,0,'a',NULL,'storage',1)").run();
  const put = (slot, item) => db.prepare("INSERT INTO chest_contents VALUES(1,?,1,?,?)").run(slot, item.name, JSON.stringify(item));
  put(0, { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 5], ["mending", 1]])] });           // started
  put(1, { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 4]])] });                          // wrong level: not used
  put(2, { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 5], ["knockback", 2]])] });       // extra enchant: not used
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }, { name: "Mending", level: 1 }, { name: "Looting", level: 3 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const asked = [];
  const sh = sharedFor(bot, {
    crafting: { request: (item, n) => { asked.push(["craft", item, n]); return { id: 1 }; }, orderStatus: () => ({ status: "queued", made: 0, count: 1 }) },
    anvil: { config: () => ({}), borrow: () => null, running: () => true, request: (name, lv, n) => { asked.push(["book", name, lv, n]); return { id: 2 }; }, orderStatus: () => ({ status: "waiting" }) }
  });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  const sv = r._survey(s.orders()[0]);
  assert.deepEqual(asked, [["book", "Looting", 3, 1]], "no crafting, only the Looting book");
  assert.ok(!sv.why.some(w => /Sharpness|Mending/.test(w)), sv.why.join("; "));
});

// The owner: "he never put the sword in [the] chest" (the order said done). The deposit calls the pick
// several times per item; it must keep saying yes until that one item is gone.
test("runner: handing over one piece survives repeated pick calls", async () => {
  const sw = { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 5]])] };
  const bot = fakeBot({ items: [sw, { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 5]])] }] });
  const s = mkStore(memDb());
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot) });
  const pick = r._one(it => it.name === "diamond_sword");
  const inv = () => bot.inventory.items();
  assert.equal(inv().filter(pick).length, 2, "before: asked twice, still yes");
  assert.equal(inv().filter(pick).length, 2);
  const first = inv().find(pick); bot.inventory.slots[first.slot] = null;   // it went into the chest
  assert.equal(inv().filter(pick).length, 0, "one handed over: the other stays");
});

// The owner: "its full of redmatter swords, and it wont drop them off". Unenchanted matter gear beyond
// what the order still needs is handed in; the order's one sword and enchanted gear stay.
test("runner: spare red matter swords go back, the order's one stays", () => {
  const rm = (more = []) => ({ name: "netherite_sword", components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_sword" } } }, ...more] });
  const bot = fakeBot({ items: [rm(), rm(), rm(), rm([ench("enchantments", [["sharpness", 5]])]), { name: "diamond_sword" }] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "RM", item: "projecte:red_matter_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot) });
  const pick = r._spareMatter(s.orders()[0]);
  const all = bot.inventory.items();
  assert.equal(all.filter(pick).length, 3, "while 3 plain ones are carried, each is surplus");
  assert.ok(!pick(all.find(i => enchOf(i).length)), "enchanted stays");
  assert.ok(!pick(all.find(i => i.name === "diamond_sword")), "plain gear isn't matter");
  // Hand them in one by one: it stops at the one the order needs.
  let given = 0;
  for (const it of [...all]) if (pick(it)) { bot.inventory.slots[it.slot] = null; given++; }
  assert.equal(given, 2);
});

test("runner: packs the kit into a shulker box, breaks it and picks it up", async () => {
  const kitSword = { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 5]])] };
  const ownApples = { name: "golden_apple", count: 10, stackSize: 64 };
  const bot = fakeBot({ items: [kitSword, { name: "golden_apple", count: 64, stackSize: 64 }, ownApples, { name: "red_shulker_box", stackSize: 1 }, { name: "diamond_pickaxe" }] });
  const pack = new Vec3(2, 64, 2), blocks = new Map(), inv = bot.inventory.slots;
  const baseBlockAt = bot.blockAt;
  bot.blockAt = p => { const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); const n = blocks.get(q.toString()); return n ? { name: n, position: q, boundingBox: "block", getProperties: () => ({}) } : baseBlockAt(p); };
  bot.placeBlock = async (ref, face) => { const i = inv.findIndex(x => x && /shulker_box$/.test(x.name)); blocks.set(ref.position.plus(face).toString(), inv[i].name); inv[i] = null; };
  let box = null;
  bot.openContainer = async () => {
    const w = { id: 4, type: "minecraft:shulker_box", slots: new Array(63).fill(null), inventoryStart: 27, inventoryEnd: 63, selectedItem: null };
    for (let s = 9; s <= 44; s++) w.slots[s + 18] = inv[s] ? { ...inv[s], slot: s + 18 } : null;
    bot.currentWindow = w; box = w; return w;
  };
  bot.clickWindow = async (slot) => { const w = bot.currentWindow, it = w.slots[slot]; if (!it) return; const e = w.slots.findIndex((x, i) => i < 27 && !x); w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; };
  bot.closeWindow = w => { for (let s = 27; s < 63; s++) inv[s - 18] = w.slots[s] ? { ...w.slots[s], slot: s - 18 } : null; bot.currentWindow = null; };
  bot.dig = async b => { const name = blocks.get(b.position.toString()); blocks.delete(b.position.toString()); const e = inv.findIndex((x, i) => i >= 9 && !x); inv[e] = { name, count: 1, stackSize: 1, slot: e, components: [{ type: "container", data: box.slots.slice(0, 27).filter(Boolean).map((it, slot) => ({ slot, item: it })) }] }; };
  const s = mkStore(memDb());
  s.setConfig({ packSpot: "2 64 2" });
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  const k = s.saveKit({ name: "PvP", shulker: "red_shulker_box", gear: [{ gearId: g.id }], extras: [{ item: "golden_apple", count: 64 }] });
  const o = s.addOrder({ type: "kit", ref: k.id });
  s.updateOrder(o.id, { status: "done", wip: ["diamond_sword|sharpness:5"] });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot), napScale: 0.01 });
  r.start();
  const ord = s.orders()[0];
  const want = [{ is: it => it.name === "diamond_sword" && enchOf(it).length, n: 1, total: 1, label: "Sword" }, { is: it => it.name === "golden_apple", n: 64, total: 64, label: "Golden Apple" }];
  const filled = await r._pack(ord, want);
  r.stop();
  assert.equal(filled.name, "red_shulker_box");
  const inside = filled.components[0].data.map(x => `${x.item.count} ${x.item.name}`).sort();
  assert.deepEqual(inside, ["1 diamond_sword", "64 golden_apple"]);
  assert.ok(bot.inventory.items().some(i => i.name === "golden_apple" && i.count === 10), "the bot keeps its own 10 apples");
  assert.ok(bot.inventory.items().some(i => i.name === "diamond_pickaxe"), "and its pickaxe");
});

test("no limit on enchantments: big presets plan instantly with a balanced tree", () => {
  const s = mkStore(memDb());
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `Custom ${String.fromCharCode(65 + (i % 26))}${i}`, level: 1 + (i % 5) }));
  assert.equal(s.saveGear({ name: "Everything", item: "diamond_sword", enchants: many }).enchants.length, 30);
  const books = many.map((e, i) => ({ id: `x${i}`, name: e.name, level: e.level, rc: 0 }));
  const t0 = Date.now();
  const p = order.plan({ rc: 0 }, books, { limit: 0, merge: true, bookMult: B.bookMult, points: B.pointsForLevel });
  assert.ok(Date.now() - t0 < 200, "fast");
  assert.equal(p.steps.length, 30);
  const used = p.steps.flatMap(st => st.right.books).sort((a, b) => a - b);
  assert.deepEqual(used.filter((v, i, a) => a.indexOf(v) === i).length, 30, "each book merged in once as a right side or inside one");
  assert.ok(p.rc <= 31, "a balanced tree: the piece goes through the anvil at most 5 times");
  assert.ok(p.steps.at(-1).left.item);
});

test("runner: 13 enchantments on one sword (balanced plan, real anvil steps)", async () => {
  const ids = ["sharpness", "unbreaking", "mending", "looting", "fire_aspect", "knockback", "sweeping_edge", "smite", "bane_of_arthropods", "c_one", "c_two", "c_three", "c_four"];
  const bot = fakeBot({ items: [{ name: "diamond_sword" }, ...ids.map(id => book(id, 2))] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Big", item: "diamond_sword", enchants: ids.map(id => ({ name: B.displayName(id), level: 2 })) });
  s.setConfig({ mergeBooks: true });
  const o = s.addOrder({ type: "gear", ref: g.id });
  s.updateOrder(o.id, { status: "done" });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot), napScale: 0.01 });
  r.start();
  const res = await r._enchant(s.orders()[0], g);
  r.stop();
  assert.deepEqual(res, { done: true });
  const sw = bot.inventory.items().find(i => i.name === "diamond_sword");
  assert.equal(enchOf(sw).length, 13);
  assert.equal(bot.stats.steps.length, 13);
});

// the owner's NBT: a crafted red matter pickaxe already has Efficiency VI, the helmet Protection IV,
// Aqua Affinity and Respiration III. Those don't make it "started", and no books are bought for them.
test("runner: enchantments matter gear is crafted with count as fresh and need no books", () => {
  const pick = more => ({ name: "netherite_pickaxe", count: 1, components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_pickaxe" } } }, ench("enchantments", [["minecraft:efficiency", 6], ...more])] });
  const bot = fakeBot({ items: [pick([])] });
  const s = mkStore(memDb());
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot) });
  const k = "projecte:red_matter_pickaxe";
  assert.deepEqual(r._enchSet(pick([])), [], "built-in Efficiency VI is not an added enchantment");
  assert.deepEqual(r._enchSet(pick([["minecraft:fortune", 3]])), ["fortune:3"]);
  assert.ok(CI.matches(pick([]), k), "crafting counts it as a fresh pickaxe");
  const g = { name: "P", item: k, enchants: [{ name: "Efficiency", level: 5 }, { name: "Efficiency", level: 10 }, { name: "Fortune", level: 3 }] };
  assert.deepEqual(g.enchants.map(e => !!r._covered(g, e)), [true, false, false]);
  assert.ok(r._finished(pick([]), { item: k, enchants: [] }), "a plain preset is done with the crafted pickaxe");
});

// The owner: the server never says "Too Expensive!", it caps each step's price. 14 books one at a time
// plan fine with no limit, every step at the cap at most; a saved old limit of 39 becomes 0, and
// an order that failed on the old limit is queued again.
test("no level limit by default; prices capped; old over-limit failures pick up again", () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ id: `x${i}`, name: `x${i}`, level: 3, rc: 0 }));
  const p = order.plan({ rc: 0 }, many, { limit: store.DEFAULTS.limit, cap: store.DEFAULTS.costCap, bookMult: () => 2, points: l => l });
  assert.equal(p.overLimit, false);
  assert.ok(p.maxStep <= 39 && p.steps.at(-1).raw > 1000);
  const db = memDb();
  db.prepare("INSERT INTO settings VALUES('kits_config', ?)").run(JSON.stringify({ limit: 39 }));
  db.prepare("INSERT INTO settings VALUES('kits_orders', ?)").run(JSON.stringify([{ id: 5, type: "gear", ref: 1, status: "failed", message: "Bot Sword: putting 14 more books on one at a time needs 8193 levels at the dearest step, over the 39 you allow" }]));
  const s = mkStore(db);
  assert.equal(s.config().limit, 0);
  assert.equal(s.recoverInterrupted(), 1);
  assert.equal(s.orders()[0].status, "queued");
});

// The owner: "still in a loop" asking crafting for red matter pickaxes while carrying a pile of them.
test("runner: fresh matter gear in the inventory counts, so crafting isn't asked again", () => {
  const pick = () => ({ name: "netherite_pickaxe", count: 1, components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_pickaxe" } } }, ench("enchantments", [["minecraft:efficiency", 6]])] });
  const bot = fakeBot({ items: [pick(), pick()] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Bot Pickaxe", item: "projecte:red_matter_pickaxe", enchants: [{ name: "Efficiency", level: 6 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const asked = [];
  const sh = sharedFor(bot, { crafting: { request: (item, n) => { asked.push([item, n]); return { id: 1 }; }, orderStatus: () => ({ status: "queued", made: 0, count: 1 }) } });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  r._survey(s.orders()[0]);
  assert.deepEqual(asked, []);
});

// The owner 2026-12-16: the whole of TorikBot froze for minutes. An order that gave up at once
// ("couldn't take a plain sword", retried later) came round again with no real pause, so
// timers, the dashboard and every other bot never got a turn. The loop must always yield.
test("runner: an order that gives up at once never starves the event loop", async () => {
  const bot = fakeBot({});
  const db = memDb(), s = mkStore(db);
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, name TEXT, detected_name TEXT, x INT, y INT, z INT, role TEXT, enabled INT); CREATE TABLE chest_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.prepare("INSERT INTO chests VALUES(1,'s',NULL,3,64,3,'storage',1)").run();
  db.prepare("INSERT INTO chest_contents VALUES(1,0,1,'diamond_sword',?)").run(JSON.stringify({ name: "diamond_sword", count: 1, components: [] }));
  const g = s.saveGear({ name: "Plain sword", item: "diamond_sword", enchants: [] });
  s.addOrder({ type: "gear", ref: g.id });
  const sh = sharedFor(bot, { storage: { sources: () => [] } });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, online: () => true, shared: () => sh, napScale: 0.01 });
  let ticks = 0; const iv = setInterval(() => ticks++, 10);
  r.start();
  await new Promise(res => setTimeout(res, 300));
  r.stop(); clearInterval(iv);
  assert.ok(ticks >= 10, `timers ran ${ticks} times while the order kept retrying`);
  assert.match(s.orders()[0].message || "", /couldn't take a plain|looking again|starting|1\/1/);
});

// The owner: "can i add another bot to the same job so they will split the work load". A piece a helper
// bot claimed is left to it: the main bot asks nobody for its gear or books.
test("team: a piece a helper bot is making isn't asked for again by the main bot", () => {
  const { newTeam } = require("../src/runner");
  const bot = fakeBot({ items: [] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  const o = s.addOrder({ type: "gear", ref: g.id });
  const asked = [];
  const sh = sharedFor(bot, {
    crafting: { request: (item, n) => { asked.push(["craft", item, n]); return { id: 1 }; }, orderStatus: () => ({ status: "queued", made: 0, count: 1 }) },
    anvil: { config: () => ({}), borrow: () => null, running: () => true, request: (name, lv, n) => { asked.push(["book", name, lv, n]); return { id: 2 }; }, orderStatus: () => ({ status: "waiting" }) }
  });
  const team = newTeam();
  team.claims.set(`${o.id}:0:0`, { by: 2, name: "Helper", state: "working" });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh, team });
  const sv = r._survey(s.orders()[0]);
  assert.deepEqual(asked, []);
  assert.ok(sv.ready);
});

// The owner: "i dont want the kits plugin taking over the auto anvil job": with the Auto anvil plugin's
// makeOn the kits bot makes missing books itself; nothing goes into the Auto anvil bot's queue.
test("survey: books of level II and up are made by the kits bot, not queued for the Auto anvil", () => {
  const bot = fakeBot({ items: [{ name: "diamond_sword" }] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const asked = [];
  const sh = sharedFor(bot, { anvil: { config: () => ({}), makeOn: () => { throw new Error("not in survey"); }, request: (...a) => { asked.push(a); return { id: 9 }; }, orderStatus: () => null } });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  const sv = r._survey(s.orders()[0]);
  assert.deepEqual(asked, []);
  assert.equal(sv.make.length, 1);
  assert.equal(sv.make[0].e.level, 5);
});

test("runOrder: makes missing books with makeOn and shows what it said", async () => {
  const bot = fakeBot({ items: [{ name: "diamond_sword" }] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const calls = [];
  const sh = sharedFor(bot, { anvil: { config: () => ({ anvil: { x: 0, y: 64, z: 0 } }), makeOn: (b, id, opts) => { calls.push(opts); return { promise: Promise.resolve({ status: "waiting", message: "not enough Sharpness books yet" }), stop() {} }; } } });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  r._start();
  const res = await r._runOrder(s.orders()[0]);
  assert.equal(res, "waiting");
  assert.equal(calls.length, 1);
  assert.match(s.orders()[0].message, /not enough Sharpness books yet/);
});

// Started red matter pieces in storage, loose or in a shulker box, count (core's indexRows(key)
// lists only unenchanted ones, so the main bot never found a helper's finished sword).
test("survey: a started red matter sword in storage or in a shulker box counts as the gear", () => {
  const bot = fakeBot({ items: [] });
  const db = memDb();
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, name TEXT, detected_name TEXT, role TEXT, enabled INT)");
  db.exec("CREATE TABLE chest_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.exec("CREATE TABLE shulker_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.prepare("INSERT INTO chests VALUES(1,0,64,0,'a',NULL,'storage',1)").run();
  const rm = more => ({ name: "netherite_sword", components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_sword" } } }, ...more] });
  const s = mkStore(db);
  const g = s.saveGear({ name: "Bot Sword", item: "projecte:red_matter_sword", enchants: [{ name: "Sharpness", level: 5 }, { name: "Looting", level: 3 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const asked = [];
  const sh = sharedFor(bot, { crafting: { request: (item, n) => { asked.push([item, n]); return { id: 1 }; }, orderStatus: () => ({ status: "queued", made: 0, count: 1 }) },
    anvil: { config: () => ({}), request: (n, l, c) => { asked.push([n, l, c]); return { id: 2 }; }, orderStatus: () => ({ status: "waiting" }) } });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  db.prepare("INSERT INTO shulker_contents VALUES(1,0,1,'netherite_sword',?)").run(JSON.stringify(rm([ench("enchantments", [["sharpness", 5], ["looting", 3]])])));
  r._survey(s.orders()[0]);
  assert.deepEqual(asked, [], "the boxed finished sword counts: nothing asked");
  db.exec("DELETE FROM shulker_contents");
  db.prepare("INSERT INTO chest_contents VALUES(1,0,1,'netherite_sword',?)").run(JSON.stringify(rm([ench("enchantments", [["sharpness", 5]])])));
  r._survey(s.orders()[0]);
  assert.deepEqual(asked.map(a => a[0]), ["Looting"], "the loose started sword counts; only its missing book");
});

// 1.1.32: after the 23:42 Docker restart a helper still carried order #65's half-made Bot Sword
// (its claim lived in memory): it skipped the sword as the order's, and the main bot couldn't see it.
test("helper: a started piece it carries that nobody works on is handed back, never its own finished gear (1.1.32)", () => {
  const { newTeam } = require("../src/runner");
  const rm = more => ({ name: "netherite_sword", components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_sword" } } }, ...more] });
  const started = rm([ench("enchantments", [["sharpness", 5]])]);
  const own = rm([ench("enchantments", [["sharpness", 5], ["looting", 3]])]);
  const bot = fakeBot({ items: [{ name: "bread", count: 5, stackSize: 64 }, started, own] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Bot Sword", item: "projecte:red_matter_sword", enchants: [{ name: "Sharpness", level: 5 }, { name: "Looting", level: 3 }] });
  const o = s.addOrder({ type: "gear", ref: g.id });
  const team = newTeam();
  const r = createRunner({ bot, id: 2, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot), team, helper: true });
  const key = "projecte:red_matter_sword|sharpness:5", ownKey = "projecte:red_matter_sword|looting:3,sharpness:5";
  assert.deepEqual(r._leftovers(), [], "nothing on record: nothing is the order's");
  s.updateOrder(o.id, { wip: [key, ownKey] });
  let l = r._leftovers();
  assert.equal(l.length, 1, "only the started sword");
  assert.equal(l[0].it, bot.inventory.slots[10]);
  assert.equal(l[0].k, key);
  assert.equal(l[0].g.name, "Bot Sword");
  team.claims.set(`${o.id}:0:0`, { by: 2, name: "Helper", state: "holding", o: o.id, g, k: key });
  assert.deepEqual(r._leftovers(), [], "it holds a claim on that piece");
  team.claims.clear();
  s.updateOrder(o.id, { status: "done" });
  assert.deepEqual(r._leftovers(), [], "the order is done");
});

test("survey: boxed rows are read once per item, not once per check (1.1.32)", () => {
  const bot = fakeBot({ items: [] });
  const db = memDb();
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, name TEXT, detected_name TEXT, role TEXT, enabled INT)");
  db.exec("CREATE TABLE chest_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.exec("CREATE TABLE shulker_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.prepare("INSERT INTO chests VALUES(1,0,64,0,'a',NULL,'storage',1)").run();
  const rm = more => ({ name: "netherite_sword", components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_sword" } } }, ...more] });
  db.prepare("INSERT INTO shulker_contents VALUES(1,0,1,'netherite_sword',?)").run(JSON.stringify(rm([ench("enchantments", [["sharpness", 5]])])));
  const s = mkStore(db);
  const g = s.saveGear({ name: "Bot Sword", item: "projecte:red_matter_sword", enchants: [{ name: "Sharpness", level: 5 }, { name: "Looting", level: 3 }] });
  s.addOrder({ type: "gear", ref: g.id });
  const sh = sharedFor(bot, { crafting: { request: () => ({ id: 1 }), orderStatus: () => ({ status: "queued", made: 0, count: 1 }) },
    anvil: { config: () => ({}), request: () => ({ id: 2 }), orderStatus: () => ({ status: "waiting" }) } });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh });
  let boxQ = 0; const prep = db.prepare.bind(db); db.prepare = sql => { if (/FROM shulker_contents/.test(sql)) boxQ++; return prep(sql); };
  r._survey(s.orders()[0]);
  assert.ok(boxQ > 0 && boxQ <= 2, `${boxQ} shulker_contents reads for one item with 2 base names`);
});

test("helper: while nothing is ready it looks for work less and less often, and at once when an order changes (1.1.32)", async () => {
  const { newTeam } = require("../src/runner");
  const bot = fakeBot({ items: [] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  const o = s.addOrder({ type: "gear", ref: g.id });   // no sword and no book anywhere: never ready
  const r = createRunner({ bot, id: 2, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot), team: newTeam(), helper: true, napScale: 0.001 });
  const sig = r._orderSig();
  s.updateOrder(o.id, { message: "1/1: Sword" });
  assert.equal(r._orderSig(), sig, "a new message alone isn't a change");
  r.start();
  await new Promise(res => setTimeout(res, 400));
  const a = r._looks();
  assert.ok(a >= 2 && a <= 12, `looked ${a} times in 400 ms (one look every 10 ms would be about 40)`);
  s.updateOrder(o.id, { retryAt: Date.now() + 60000 });   // the main bot retried it
  assert.notEqual(r._orderSig(), sig);
  await new Promise(res => setTimeout(res, 80));
  const b = r._looks();
  r.stop();
  assert.ok(b > a, `looked again at once after the order changed (${a} -> ${b})`);
});

// 1.1.33 (2026-12-27): a Red Matter Pickaxe ended on the ground after an anvil step with a full
// inventory. With no room (and nothing it may empty), the anvil isn't used at all.
test("runner: a full inventory never goes to the anvil; nothing is moved (1.1.33)", async () => {
  const bones = Array.from({ length: 34 }, () => ({ name: "bone", count: 64, stackSize: 64 }));
  const bot = fakeBot({ level: 50, items: [{ name: "diamond_sword" }, book("sharpness", 5), ...bones] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  const o = s.addOrder({ type: "gear", ref: g.id });
  s.updateOrder(o.id, { status: "done" });
  let opened = 0; const open = bot.openBlock; bot.openBlock = async (...a) => { opened++; return open(...a); };
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, online: () => true, shared: () => sharedFor(bot), napScale: 0.01 });
  r.start();
  await assert.rejects(r._enchant(s.orders()[0], g), /no room in the inventory for the anvil \(0 free/);
  r.stop();
  assert.equal(opened, 0, "the anvil was never opened");
  assert.equal(bot.stats.steps.length, 0);
  assert.ok(bot.inventory.items().some(i => i.name === "diamond_sword") && bot.inventory.items().some(i => i.name === "enchanted_book"));
});

// With room, the same order goes through as before.
test("runner: with two free slots the step runs (1.1.33)", async () => {
  const bones = Array.from({ length: 32 }, () => ({ name: "bone", count: 64, stackSize: 64 }));
  const bot = fakeBot({ level: 50, items: [{ name: "diamond_sword" }, book("sharpness", 5), ...bones] });
  const s = mkStore(memDb());
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  const o = s.addOrder({ type: "gear", ref: g.id });
  s.updateOrder(o.id, { status: "done" });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, online: () => true, shared: () => sharedFor(bot), napScale: 0.01 });
  r.start();
  const res = await r._enchant(s.orders()[0], g);
  r.stop();
  assert.deepEqual(res, { done: true });
  assert.equal(bot.stats.steps.length, 1);
});

test("runner 1.1.34: no way to walk to the anvil twice in 10 minutes: the return command once, then one more walk", async () => {
  const bot = fakeBot();
  bot.entity.position = new Vec3(60.5, 64, 0.5);   // 55 blocks from the anvil (5, 64, 0)
  bot.entity.onGround = true; bot.entity.velocity = new Vec3(0, 0, 0);
  const chats = []; bot.chat = m => { chats.push(m); if (m === "/home") bot.entity.position = new Vec3(20.5, 64, 0.5); };
  const walk = async g => { if (bot.entity.position.x > 30) throw Object.assign(new Error("No path to the goal!"), { name: "NoPath" }); bot.entity.position = new Vec3(g.x + 1.5, g.y, g.z + 0.5); };
  const db = memDb(), s = mkStore(db);
  const says = [];
  const r = createRunner({ bot, id: 1, store: s, goals, walk, online: () => true, shared: () => sharedFor(bot), napScale: 0.01, notify: m => says.push(String(m)), log: (l, m) => says.push(String(m)) });
  r.start();
  try {
    const p = new Vec3(5, 64, 0);
    await assert.rejects(r._goNear(p, "anvil"), /No path/, "the first time: as before");
    assert.deepEqual(chats, []);
    await r._goNear(p, "anvil");
    assert.deepEqual(chats, ["/home"], "the second time in 10 minutes: back with /home");
    assert.ok(bot.entity.position.distanceTo(p) <= 4, "then walked to the anvil");
    bot.entity.position = new Vec3(60.5, 64, 0.5);
    await assert.rejects(r._goNear(p, "anvil"), /No path/);
    await assert.rejects(r._goNear(p, "anvil"), /No path/);
    assert.deepEqual(chats, ["/home"], "not again within 10 minutes");
    await assert.rejects(r._goNear(p, "packing spot"), /No path/);
    await assert.rejects(r._goNear(p, "packing spot"), /No path/);
    assert.deepEqual(chats, ["/home"], "only for the anvil");
  } finally { r.stop(); }
});

// ---- 1.1.37: named shulker boxes ----
function boxDb() {
  const db = memDb();
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, name TEXT, detected_name TEXT, role TEXT, enabled INT)");
  db.exec("CREATE TABLE chest_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.exec("CREATE TABLE shulker_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.prepare("INSERT INTO chests VALUES(1,0,64,0,'a',NULL,'storage',1)").run();
  db.prepare("INSERT INTO chests VALUES(2,3,64,0,'b',NULL,'storage',1)").run();
  return db;
}
const boxItem = (name, customName = null, inside = []) => ({ name, count: 1, stackSize: 1, customName, components: inside.length ? [{ type: "container", data: inside.map((it, slot) => ({ slot, item: it })) }] : [] });
const boxRow = (db, chest, slot, item) => db.prepare("INSERT INTO chest_contents VALUES(?,?,1,?,?)").run(chest, slot, item.name, JSON.stringify(item));

test("survey 1.1.37: an empty named shulker box counts when no plain one is left; a full one or the setting off doesn't", () => {
  const bot = fakeBot({ items: [] });
  const db = boxDb(), s = mkStore(db);
  s.setConfig({ craftShulkers: false });
  assert.equal(s.config().namedShulkers, true, "on by default");
  const k = s.saveKit({ name: "Apples", extras: [{ item: "golden_apple", count: 1 }] });
  s.addOrder({ type: "kit", ref: k.id });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot) });
  const boxWhy = () => (r._survey(s.orders()[0]).why || []).filter(w => /shulker/i.test(w));
  assert.deepEqual(boxWhy(), ["no empty shulker_box in storage"], "no box at all: it waits");
  boxRow(db, 1, 0, boxItem("black_shulker_box", "Building blocks", [{ name: "dirt", count: 64 }]));
  assert.equal(boxWhy().length, 1, "a named box with things in it doesn't count");
  boxRow(db, 1, 1, boxItem("pink_shulker_box", "Starter Kit"));
  db.prepare("INSERT INTO shulker_contents VALUES(1,1,64,'dirt','{}')").run();
  assert.equal(boxWhy().length, 1, "nor one storage recorded things in");
  db.exec("DELETE FROM shulker_contents");
  assert.deepEqual(boxWhy(), [], "an empty named box counts");
  s.setConfig({ namedShulkers: false });
  assert.deepEqual(boxWhy(), ["no empty shulker_box in storage"], "with the setting off it doesn't");
  boxRow(db, 2, 0, boxItem("shulker_box"));
  assert.deepEqual(boxWhy(), [], "a plain box always counts");
  assert.deepEqual(r._emptyBoxRows("pink_shulker_box").length, 0, "plain rows only by default");
  assert.deepEqual(r._emptyBoxRows("pink_shulker_box", true).map(x => x.item.customName), ["Starter Kit"]);
  assert.deepEqual(r._emptyBoxRows("black_shulker_box", true).length, 0, "the full named box is never an empty one");
});

test("pack 1.1.37: from storage a plain empty box goes first, then a named one with 'kit' in its name, then other names; never a full one", async () => {
  const bot = fakeBot({ items: [] });
  const inv = bot.inventory.slots, packAt = new Vec3(2, 64, 2), baseBlockAt = bot.blockAt;
  // Something already stands on the packing spot, so each try stops right after taking its box.
  bot.blockAt = p => (Math.floor(p.x) === 2 && Math.floor(p.y) === 64 && Math.floor(p.z) === 2) ? { name: "red_shulker_box", position: packAt, boundingBox: "block", getProperties: () => ({}) } : baseBlockAt(p);
  const db = boxDb(), s = mkStore(db);
  s.setConfig({ packSpot: "2 64 2" });
  const k = s.saveKit({ name: "Apples", extras: [{ item: "golden_apple", count: 1 }] });
  const o = s.addOrder({ type: "kit", ref: k.id });
  s.updateOrder(o.id, { status: "done" });
  // The chests as the server has them (slot = index) and as storage recorded them.
  const world = { 1: [boxItem("black_shulker_box", "Ｂｕｉｌｄｉｎｇ ｂｌｏｃｋｓ", [{ name: "dirt", count: 64 }]), boxItem("pink_shulker_box", "Helmets")],
                  2: [boxItem("cyan_shulker_box", "Ｓｔａｒｔｅｒ ｋｉｔ"), null, null, boxItem("shulker_box")] };
  for (const [chest, list] of Object.entries(world)) list.forEach((it, slot) => { if (it) { it.slot = slot; boxRow(db, Number(chest), slot, it); } });
  const chests = lib("trade").chests, real = chests.takeFromNetwork, took = [];
  chests.takeFromNetwork = async (b, opt) => {
    const list = world[opt.chests[0].id] || [], i = list.findIndex(it => it && opt.pick(it));
    took.push(i < 0 ? null : list[i].customName || "plain");
    if (i < 0) return { got: 0, problems: [] };
    const e = inv.findIndex((x, n) => n >= 9 && !x);
    inv[e] = { ...list[i], slot: e }; list[i] = null;
    return { got: 1, problems: [] };
  };
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot), napScale: 0.01 });
  r.start();
  const carried = () => bot.inventory.items().filter(i => /shulker_box$/.test(i.name)).map(i => i.customName || "plain");
  // After each try storage moves the taken box out of its records and the bot hands it back.
  const handBack = () => { for (let n = 9; n <= 44; n++) if (inv[n] && /shulker_box$/.test(inv[n].name)) inv[n] = null; };
  const forget = name => db.prepare("DELETE FROM chest_contents WHERE json_extract(item_json, '$.customName') IS ? ").run(name);
  try {
    await assert.rejects(r._pack(s.orders()[0], []), /already a shulker box at the packing spot/);
    assert.deepEqual(carried(), ["plain"], "the plain box first");
    handBack(); forget(null);
    await assert.rejects(r._pack(s.orders()[0], []), /already a shulker box at the packing spot/);
    assert.deepEqual(carried(), ["Ｓｔａｒｔｅｒ ｋｉｔ"], "then the named one with 'kit' in its name (fullwidth letters too), though pink comes before cyan");
    handBack(); forget("Ｓｔａｒｔｅｒ ｋｉｔ");
    await assert.rejects(r._pack(s.orders()[0], []), /already a shulker box at the packing spot/);
    assert.deepEqual(carried(), ["Helmets"], "then any other empty named box");
    handBack(); forget("Helmets");
    await assert.rejects(r._pack(s.orders()[0], []), /no empty shulker box to pack the kit in/, "the full named box is never taken");
    assert.deepEqual(took, ["plain", "Ｓｔａｒｔｅｒ ｋｉｔ", "Helmets"]);
    // With the setting off a named box is never taken.
    world[1][1] = boxItem("pink_shulker_box", "Helmets"); world[1][1].slot = 1; boxRow(db, 1, 1, world[1][1]);
    s.setConfig({ namedShulkers: false });
    await assert.rejects(r._pack(s.orders()[0], []), /no empty shulker box to pack the kit in/);
    assert.deepEqual(carried(), []);
  } finally { chests.takeFromNetwork = real; r.stop(); }
});

test("pack 1.1.37: with only a named empty box it packs the kit into that one, and the kit keeps the box's name", async () => {
  const kitSword = { name: "diamond_sword", components: [ench("enchantments", [["sharpness", 5]])] };
  const bot = fakeBot({ items: [kitSword, { name: "golden_apple", count: 64, stackSize: 64 }, { name: "pink_shulker_box", stackSize: 1, customName: "Starter Kit" }, { name: "diamond_pickaxe" }] });
  const blocks = new Map(), boxNames = new Map(), inv = bot.inventory.slots;
  const baseBlockAt = bot.blockAt;
  bot.blockAt = p => { const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); const n = blocks.get(q.toString()); return n ? { name: n, position: q, boundingBox: "block", getProperties: () => ({}) } : baseBlockAt(p); };
  bot.placeBlock = async (ref, face) => { const i = inv.findIndex(x => x && /shulker_box$/.test(x.name)), at = ref.position.plus(face).toString(); blocks.set(at, inv[i].name); boxNames.set(at, inv[i].customName ?? null); inv[i] = null; };
  let box = null;
  bot.openContainer = async () => {
    const w = { id: 4, type: "minecraft:shulker_box", slots: new Array(63).fill(null), inventoryStart: 27, inventoryEnd: 63, selectedItem: null };
    for (let s = 9; s <= 44; s++) w.slots[s + 18] = inv[s] ? { ...inv[s], slot: s + 18 } : null;
    bot.currentWindow = w; box = w; return w;
  };
  bot.clickWindow = async (slot) => { const w = bot.currentWindow, it = w.slots[slot]; if (!it) return; const e = w.slots.findIndex((x, i) => i < 27 && !x); w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; };
  bot.closeWindow = w => { for (let s = 27; s < 63; s++) inv[s - 18] = w.slots[s] ? { ...w.slots[s], slot: s - 18 } : null; bot.currentWindow = null; };
  // The server keeps a placed box's name and gives it back on the dropped item.
  bot.dig = async b => { const at = b.position.toString(), name = blocks.get(at); blocks.delete(at); const e = inv.findIndex((x, i) => i >= 9 && !x); inv[e] = { name, customName: boxNames.get(at), count: 1, stackSize: 1, slot: e, components: [{ type: "container", data: box.slots.slice(0, 27).filter(Boolean).map((it, slot) => ({ slot, item: it })) }] }; };
  const s = mkStore(memDb());
  s.setConfig({ packSpot: "2 64 2", namedShulkers: false });
  const g = s.saveGear({ name: "Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }] });
  const k = s.saveKit({ name: "PvP", gear: [{ gearId: g.id }], extras: [{ item: "golden_apple", count: 64 }] });
  const o = s.addOrder({ type: "kit", ref: k.id });
  s.updateOrder(o.id, { status: "done", wip: ["diamond_sword|sharpness:5"] });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sharedFor(bot), napScale: 0.01 });
  r.start();
  const want = () => [{ is: it => it.name === "diamond_sword" && enchOf(it).length, n: 1, total: 1, label: "Sword" }, { is: it => it.name === "golden_apple", n: 64, total: 64, label: "Golden Apple" }];
  try {
    await assert.rejects(r._pack(s.orders()[0], want()), /no empty shulker box to pack the kit in/, "setting off: the named box isn't used");
    s.setConfig({ namedShulkers: true });
    const filled = await r._pack(s.orders()[0], want());
    assert.equal(filled.name, "pink_shulker_box");
    assert.equal(filled.customName, "Starter Kit", "the kit keeps the box's name");
    assert.deepEqual(filled.components[0].data.map(x => `${x.item.count} ${x.item.name}`).sort(), ["1 diamond_sword", "64 golden_apple"]);
    assert.ok(bot.inventory.items().some(i => i.name === "diamond_pickaxe"), "the bot keeps its pickaxe");
  } finally { r.stop(); }
});
