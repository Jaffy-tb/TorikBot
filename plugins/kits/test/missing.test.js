// 1.1.40: what no bot can get for a while is left out of a kit, unless it is a must.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { createRunner, newTeam } = require("../src/runner");
const missing = require("../src/missing");
const lib = require("../src/core-lib");
const { book, enchOf, ench, memDb, mkStore, fakeBot, goals, sharedFor } = require("./fake-bot");
const MIN = 60000;

// The librarian's settings: Overload wanted, `sellers` = [[uses, maxUses], ...] of its trades.
function librarian(db, sellers, wanted = ["Overload"]) {
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
  put("librarian_config", { wanted: wanted.map(name => ({ name })) });
  put("librarian_offers", Object.fromEntries(sellers.map(([uses, maxUses], i) => [`${i},64,0`, { at: 1, offers: [{ uses, maxUses, disabled: false, enchants: [{ name: "Overload", level: 3 }] }] }])));
}
// A kits bot whose anvil can't make Overload; deliveries land in `stored`.
function setup(t, { items, sellers = [[12, 12]], preset, kit, config = {}, make } = {}) {
  const clock = { t: 1e12 }, bot = fakeBot({ items }), db = memDb(), s = mkStore(db), told = [], calls = [], stored = [];
  librarian(db, sellers);
  s.setConfig({ packSpot: "2 64 2", ...config });
  const gear = [preset].flat().map(p => s.saveGear(p));
  const o = kit ? s.addOrder({ type: "kit", ref: s.saveKit({ name: "Bot Kit", gear: gear.map(g => ({ gearId: g.id })), ...kit }).id, count: kit.count || 1 }) : s.addOrder({ type: "gear", ref: gear[0].id });
  const sh = sharedFor(bot, { anvil: { config: () => ({ anvil: { x: 5, y: 64, z: 0 } }),
    makeOn: (b, id, opts) => { calls.push(`${opts.name} ${opts.level}`); return { promise: Promise.resolve(make ? make(opts, bot) : { status: "waiting", message: `not enough ${opts.name} books yet: 1 more ${opts.name} III needed (the librarian job buys more)` }), stop() {} }; } } });
  sh.storage = {};
  // Plain swords and helmets lie in storage, as many as it takes.
  const CH = lib("trade").chests, real = { ...CH };
  CH.indexRows = (_, n) => /^diamond_(sword|helmet)$/.test(n) ? [{ chest: { id: 1 }, slot: 0, count: 9, item: { name: n, components: [] } }] : [];
  CH.takeFromNetwork = async (b, { item }) => { const inv = b.inventory.slots, i = inv.findIndex((v, i) => i >= 9 && !v); inv[i] = { name: item, count: 1, stackSize: 1, components: [], slot: i }; return { got: 1, problems: [] }; };
  CH.depositNamed = async (b, { pick }) => { const inv = b.inventory.slots; let n = 0; for (let i = 9; i < 45; i++) if (inv[i] && pick(inv[i])) { stored.push(inv[i]); inv[i] = null; n++; } return { stored: n, left: 0, problems: [] }; };
  t.after(() => { Object.assign(CH, real); });
  const r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh, napScale: 0.001, now: () => clock.t, notify: m => told.push(m) });
  r._start();
  return { clock, bot, db, s, o, r, sh, told, calls, stored, order: () => s.orders().find(x => x.id === o.id), run: () => r._runOrder(s.orders().find(x => x.id === o.id)) };
}
const SWORD = { name: "Bot Sword", item: "diamond_sword", enchants: [{ name: "Sharpness", level: 5 }, { name: "Overload", level: 3 }] };

test("a sold out book: the piece waits an hour, then it is made without it and says so", async t => {
  const x = setup(t, { items: [book("sharpness", 5)], preset: SWORD });
  assert.equal(await x.run(), "waiting");
  assert.match(x.order().message, /not enough Overload books yet.*made without Overload III if it isn't there in 60 min/);
  const [m] = x.r._missing.list();
  assert.deepEqual([m.what, m.why, m.over, m.optionalFor, m.mustFor, m.leaveAt], ["Overload III", "the only librarian selling it is sold out", false, ["Bot Sword"], [], x.clock.t + 60 * MIN]);
  x.clock.t += 55 * MIN;
  assert.equal(await x.run(), "waiting");
  assert.equal(x.order().retryAt, x.clock.t + 5 * MIN, "looks again when the hour is up, not ten minutes later");
  x.clock.t += 5 * MIN;
  assert.equal(await x.run(), "done");
  assert.deepEqual(x.stored.map(i => [i.name, enchOf(i)]), [["diamond_sword", [["sharpness", 5]]]]);
  assert.equal(x.order().message, "made 1 Bot Sword without Overload III");
  assert.ok(x.told.some(m => /making it without Overload III: the only librarian selling it is sold out/.test(m)), x.told.join("\n"));
  assert.equal(x.r._missing.list()[0].left, 1);
  // The next one doesn't wait another hour, and doesn't walk to the anvil for it again right away.
  x.bot.inventory.slots[21] = { ...book("sharpness", 5), slot: 21 };
  const n = x.calls.length, o2 = x.s.addOrder({ type: "gear", ref: 1 });
  assert.equal(await x.r._runOrder(x.s.orders().find(y => y.id === o2.id)), "done");
  assert.equal(x.calls.length, n);
  assert.equal(x.r._missing.list()[0].left, 2);
});

test("a must is waited for: the usual ones, a tick on the preset, also one set while the order waits", async t => {
  const x = setup(t, { items: [book("overload", 3)], preset: SWORD });
  await x.run(); x.clock.t += 600 * MIN;
  assert.equal(await x.run(), "waiting", "Sharpness is a must by itself");
  assert.deepEqual(x.r._missing.list().map(m => [m.what, m.mustFor]), [["Sharpness V", ["Bot Sword"]]]);
  const y = setup(t, { items: [book("sharpness", 5)], preset: { ...SWORD, enchants: [SWORD.enchants[0], { name: "Overload", level: 3, must: true }] } });
  await y.run(); y.clock.t += 600 * MIN;
  assert.equal(await y.run(), "waiting");
  assert.doesNotMatch(y.order().message, /without/);
  y.s.saveGear({ id: 1, ...SWORD, enchants: [SWORD.enchants[0], { name: "Overload", level: 3, must: false }] });
  assert.equal(await y.run(), "done", "the tick taken off counts for the order that waits");
});

test("the setting off: every order waits as before; \"Don't wait for it\" ends the wait at once", async t => {
  const items = () => [book("sharpness", 5)];
  const x = setup(t, { items: items(), preset: SWORD, config: { leaveOut: false } });
  await x.run(); x.clock.t += 6000 * MIN;
  assert.equal(await x.run(), "waiting");
  assert.equal(x.r._missing.list()[0].leaveAt, null);
  const y = setup(t, { items: items(), preset: SWORD });
  await y.run();
  assert.ok(missing.create(y.s, { now: () => y.clock.t }).leaveNow("overload:3"));
  assert.equal(await y.run(), "done");
});

test("the book turns up: it goes in after all, and the notice goes", async t => {
  const x = setup(t, { items: [book("sharpness", 5)], preset: SWORD });
  await x.run(); x.clock.t += 90 * MIN;
  x.bot.inventory.slots[20] = { ...book("overload", 3), slot: 20 };
  assert.equal(await x.run(), "done");
  assert.deepEqual(enchOf(x.stored[0]).map(e => e[0]).sort(), ["overload", "sharpness"]);
  assert.deepEqual(x.r._missing.list(), []);
  assert.equal(x.order().message, "made 1 Bot Sword");
});

test("books that keep coming start the time again; one the index only promises doesn't", async t => {
  const x = setup(t, { items: [book("sharpness", 5)], preset: SWORD });
  await x.run(); x.clock.t += 50 * MIN;
  x.s.setBookChest("overload", { name: "Overload", books: ["overload:1", "overload:1"], at: x.clock.t });
  assert.equal(await x.run(), "waiting"); x.clock.t += 50 * MIN;
  assert.equal(await x.run(), "waiting", "two more books 50 minutes ago: on its way");
  // Put away and taken out again for another try: no news.
  x.s.setBookChest("overload", { name: "Overload", books: [], at: x.clock.t }); x.r._survey(x.order());
  x.s.setBookChest("overload", { name: "Overload", books: ["overload:1", "overload:1"], at: x.clock.t }); x.clock.t += 10 * MIN;
  assert.equal(await x.run(), "done");
  const M = missing.create(x.s, { now: () => x.clock.t }), since = M.gap("a:1", { what: "A", name: "A", level: 1 }).since;
  x.clock.t += 30 * MIN; M.ok("a:1"); x.clock.t += MIN;
  assert.equal(M.gap("a:1", { what: "A", name: "A", level: 1 }).since, since, "promised, not there");
  M.ok("a:1"); x.clock.t += 31 * MIN;
  assert.equal(M.gap("a:1", { what: "A", name: "A", level: 1 }).since, x.clock.t, "it really was there for a while");
});

test("a slow server or a restart at the anvil never counts as \"can't be had\"", async t => {
  const x = setup(t, { items: [book("sharpness", 5)], preset: SWORD, make: () => ({ status: "failed", message: "the window closed by itself" }) });
  await x.run(); x.clock.t += 90 * MIN;
  assert.equal(await x.run(), "waiting");
});

test("a piece never loses its last enchantment", async t => {
  const x = setup(t, { items: [], preset: { name: "Overload sword", item: "diamond_sword", enchants: [{ name: "Overload", level: 3 }] } });
  await x.run(); x.clock.t += 600 * MIN;
  assert.equal(await x.run(), "waiting");
  assert.deepEqual(x.stored, []);
});

// A bot that can place, fill and break a shulker box.
function withBox(bot) {
  const blocks = new Map(), inv = bot.inventory.slots, at = bot.blockAt, anvil = { open: bot.openBlock, click: bot.clickWindow, close: bot.closeWindow };
  bot.blockAt = p => { const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), n = blocks.get(q.toString()); return n ? { name: n, position: q, boundingBox: "block", getProperties: () => ({}) } : at(p); };
  bot.placeBlock = async (ref, face) => { const i = inv.findIndex(x => x && /shulker_box$/.test(x.name)); blocks.set(ref.position.plus(face).toString(), inv[i].name); inv[i] = null; };
  let box = null;
  bot.openContainer = async b => {
    if (!/shulker/.test(b?.name || "")) return anvil.open(b);
    const w = { id: 4, type: "minecraft:shulker_box", slots: new Array(63).fill(null), inventoryStart: 27, inventoryEnd: 63, selectedItem: null };
    for (let s = 9; s <= 44; s++) w.slots[s + 18] = inv[s] ? { ...inv[s], slot: s + 18 } : null;
    bot.currentWindow = box = w; return w;
  };
  bot.openBlock = bot.openContainer;
  bot.clickWindow = async (slot, b, m) => { const w = bot.currentWindow; if (w?.id !== 4) return anvil.click(slot, b, m); const it = w.slots[slot]; if (!it) return; const e = w.slots.findIndex((x, i) => i < 27 && !x); w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; };
  bot.closeWindow = w => { if (w.id !== 4) return anvil.close(w); for (let s = 27; s < 63; s++) inv[s - 18] = w.slots[s] ? { ...w.slots[s], slot: s - 18 } : null; bot.currentWindow = null; };
  bot.dig = async b => { blocks.delete(b.position.toString()); const e = inv.findIndex((x, i) => i >= 9 && !x); inv[e] = { name: b.name, count: 1, stackSize: 1, slot: e, components: [{ type: "container", data: box.slots.slice(0, 27).filter(Boolean).map((it, slot) => ({ slot, item: it })) }] }; };
}
test("a whole kit: packed without the book, with fewer apples, and a piece that already has the book keeps it", async t => {
  const HELMET = { name: "Bot Helmet", item: "diamond_helmet", enchants: [{ name: "Protection", level: 4 }, { name: "Overload", level: 3 }] };
  const x = setup(t, { items: [book("sharpness", 5), book("protection", 4), { name: "diamond_helmet", components: [ench("enchantments", [["overload", 3]])] },
    { name: "golden_apple", count: 10, stackSize: 64 }, { name: "red_shulker_box" }], preset: [SWORD, HELMET], kit: { extras: [{ item: "golden_apple", count: 64 }, { item: "ender_pearl", count: 16 }] } });
  withBox(x.bot);
  assert.equal(await x.run(), "waiting");
  assert.deepEqual(x.r._missing.list().map(m => m.what).sort(), ["Overload III", "ender_pearl", "golden_apple"]);
  x.clock.t += 61 * MIN;
  assert.equal(await x.run(), "done");
  const box = x.stored.find(i => /shulker/.test(i.name)), inside = box.components[0].data.map(c => `${c.item.count} ${c.item.name} ${enchOf(c.item).map(e => e[0]).sort().join("+")}`.trim()).sort();
  assert.deepEqual(inside, ["1 diamond_helmet overload+protection", "1 diamond_sword sharpness", "10 golden_apple"]);
  assert.match(x.order().message, /^made 1 Bot Kit without Overload III \(Bot Sword\), 54 of 64 golden_apple, ender_pearl$/);
  assert.deepEqual(x.order().without, [], "the next kit starts from the full list");
});

test("totems are a must, and a kit never ends up empty", async t => {
  const x = setup(t, { items: [{ name: "red_shulker_box" }], preset: [], kit: { extras: [{ item: "golden_apple", count: 8 }] } });
  await x.run(); x.clock.t += 600 * MIN;
  assert.equal(await x.run(), "waiting");
  assert.ok(missing.mustExtra({ item: "totem_of_undying" }) && !missing.mustExtra({ item: "totem_of_undying", must: false }) && !missing.mustExtra({ item: "bread" }));
});

test("a preset without enchantments, or with only what the gear is crafted with, can be made", async t => {
  const x = setup(t, { items: [{ name: "red_shulker_box" }], preset: { name: "Plain", item: "diamond_sword", enchants: [] }, kit: {} });
  withBox(x.bot);
  assert.equal(await x.run(), "done");
  assert.deepEqual(x.stored[0].components[0].data.map(c => c.item.name), ["diamond_sword"]);
});

test("helpers: they see what a kit goes without; a piece they stored stays as agreed when the book turns up", async t => {
  const x = setup(t, { items: [], preset: SWORD });
  await x.run(); x.clock.t += 61 * MIN;
  assert.equal(await x.run(), "waiting", "Sharpness is still missing");
  assert.match(x.order().message, /1 Sharpness V.*goes without Overload III/);
  assert.deepEqual(x.r._piecesOf(x.order())[0].enchants.map(e => e.name), ["Sharpness"]);
  const team = newTeam(), r = createRunner({ bot: x.bot, id: 1, store: x.s, goals, walk: async () => {}, shared: () => x.sh, now: () => x.clock.t, team }); r._start();
  team.claims.set(`${x.o.id}:0:0`, { by: 2, name: "Helper", state: "stored" });
  x.bot.inventory.slots[20] = { ...book("overload", 3), slot: 20 };
  await r._runOrder(x.order());
  assert.deepEqual(x.order().without.map(w => w.k), ["overload:3"]);
});

test("why: what the librarian knows about it", t => {
  const db = memDb(), s = mkStore(db), M = missing.create(s), why = () => M.why("overload:3", { name: "Overload", level: 3 });
  assert.match(why(), /no librarian job/);
  librarian(db, [], ["Mending"]); assert.match(why(), /isn't on the librarian's list/);
  librarian(db, []); assert.match(why(), /hasn't brought any yet/);
  librarian(db, [[3, 3], [3, 3]]); assert.match(why(), /all 2 librarians selling it are sold out/);
  librarian(db, [[3, 3], [1, 3]]); assert.match(why(), /hasn't bought enough/);
});

test("an order for two: a helper's piece for the second one is seen by the main bot", async t => {
  const x = setup(t, { items: [book("sharpness", 5)], preset: { ...SWORD, enchants: [SWORD.enchants[0]] } });
  x.s.updateOrder(x.o.id, { count: 2 });
  const team = newTeam(), r = createRunner({ bot: x.bot, id: 1, store: x.s, goals, walk: async () => {}, shared: () => x.sh, now: () => x.clock.t, team }); r._start();
  team.claims.set(`${x.o.id}:1:0`, { by: 2, name: "Helper", state: "working" });
  assert.equal(await r._runOrder(x.order()), "later");
  assert.equal(x.order().made, 1);
  assert.match(x.order().message, /Helper is making it/);
});

test("1.1.41: an order from another TorikBot goes by its own copy, not by the preset here that has the same id", async t => {
  const tick = must => ({ ...SWORD, enchants: [SWORD.enchants[0], { name: "Overload", level: 3, must }] });
  for (const [there, here, ends] of [[false, true, "done"], [true, false, "waiting"]]) {
    const other = mkStore(memDb()); other.addOrder({ type: "gear", ref: other.saveGear(tick(there)).id });
    const x = setup(t, { items: [book("sharpness", 5)], preset: tick(here) });   // same id, name and item here
    x.s.updateOrder(x.o.id, { snapshot: other.orders()[0].snapshot });
    await x.run(); x.clock.t += 61 * MIN;
    assert.equal(await x.run(), ends);
  }
  // The same for a kit's extras and its pieces.
  const kitOf = (s, must) => { const g = s.saveGear(tick(must)); s.saveKit({ name: "Kit", gear: [{ gearId: g.id }], extras: [{ item: "bread", count: 1, must }] }); return s.addOrder({ type: "kit", ref: 1 }); };
  const a = mkStore(memDb()), b = mkStore(memDb()), M = missing.create(b), oa = kitOf(a, true), ob = kitOf(b, false), e = SWORD.enchants[1], x = { item: "bread", count: 1 };
  assert.deepEqual([oa, ob].map(o => [M.gearMust(o.snapshot.gearPresets[0], o.snapshot.gearPresets[0].enchants[1]), M.extraMust(o, o.snapshot.extras[0])]), [[true, true], [false, false]]);
  // An order from before has no uid: the preset here counts when it has the same name and item too.
  const { uid, ...old } = ob.snapshot.gearPresets[0];
  assert.equal(M.gearMust({ ...old, enchants: [] }, { ...e, must: true }), false);
  assert.equal(M.gearMust({ ...old, name: "Other" }, { ...e, must: true }), true);
  // Editing a preset keeps what it is, so ticks changed later still count for its orders.
  b.saveGear({ id: 1, ...tick(true) }); b.saveKit({ id: 1, name: "Kit 2", gear: [{ gearId: 1 }], extras: [{ item: "bread", count: 1, must: true }] });
  assert.ok(M.gearMust(ob.snapshot.gearPresets[0], e) && M.extraMust(ob, x));
});
