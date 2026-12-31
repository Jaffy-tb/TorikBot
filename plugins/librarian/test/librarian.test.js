const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { Vec3 } = require("vec3");
const { runCycle, scan, wantedFor } = require("../src/runner");
const { parseOffers } = require("../src/villagers");
const books = require("../src/books");
const store = require("../src/store");

const ITEMS = { 1: "wheat", 2: "emerald", 3: "bread", 4: "paper", 5: "book", 6: "enchanted_book" };
const ID = Object.fromEntries(Object.entries(ITEMS).map(([k, v]) => [v, Number(k)]));
const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z, r: 1 }); } } };
const ENCH = { mending: 23, unbreaking: 40, sharpness: 33 };
const offer = (o) => ({ inputItem1: { itemId: ID.emerald, itemCount: o.price, components: [] },
  outputItem: { itemId: ID.enchanted_book, itemCount: 1, components: o.components || [{ type: "stored_enchantments", data: { enchantments: [{ id: o.id ?? ENCH[o.ench], level: o.level || 1 }] } }] },
  inputItem2: { itemId: ID.book, itemCount: 1, components: [] },
  tradeDisabled: false, nbTradeUses: o.uses || 0, maximumNbTradeUses: o.max || 12, xp: 2, specialPrice: 0, priceMultiplier: 0.2, demand: 0 });

// A fake world: the bot's 36 slots are shared by its inventory and every window it opens.
function world({ inventory = [], chests = {}, villagers = [], ignoreTrades = false }) {
  const bot = new EventEmitter();
  const player = Array(36).fill(null);
  const mk = (name, count, extra) => ({ name, count, type: ID[name], stackSize: name === "enchanted_book" ? 1 : 64, ...extra });
  inventory.forEach(([n, c], i) => { player[i] = mk(n, c); });
  bot.registry = { items: Object.fromEntries(Object.entries(ITEMS).map(([k, v]) => [k, { name: v }])), itemsByName: {}, foodsByName: { bread: {} },
    blocksByName: { chest: { id: 50 } }, entitiesByName: { villager: { metadataKeys: ["a", "b", "baby"] } } };
  bot.entity = { position: new Vec3(0, 64, 0), eyeHeight: 1.62 };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = q => { bot.quickBarSlot = q; };
  const invProxy = new Proxy([], { get: (t, k) => /^\d+$/.test(k) ? (k >= 9 && k <= 44 ? player[k - 9] : null) : t[k] });
  bot.inventory = { slots: invProxy, items: () => player.map((it, k) => it && it.count > 0 ? Object.assign(it, { slot: 9 + k }) : null).filter(Boolean) };
  bot.supportFeature = () => true; bot._syncWindow = async () => {};
  bot.lookAt = async () => {}; bot.clearControlStates = () => {};
  bot.walks = []; bot.dropped = [];
  bot.findBlocks = ({ maxDistance }) => Object.keys(chests).map(k => new Vec3(...k.split(",").map(Number))).filter(p => p.distanceTo(bot.entity.position) <= maxDistance);
  bot.blockAt = p => chests[`${p.x},${p.y},${p.z}`] ? { name: "chest", position: p, getProperties: () => ({}) } : { name: "stone", position: p };
  const windowOf = (top, extra) => {
    const n = top.length;
    const slots = new Proxy(top, { get: (t, k) => /^\d+$/.test(k) ? (Number(k) < n ? t[k] : player[k - n] ?? null) : t[k],
      set: (t, k, v) => { if (Number(k) < n) t[k] = v; else player[k - n] = v; return true; } });
    return Object.assign(new EventEmitter(), { id: 1, inventoryStart: n, inventoryEnd: n + 36, slots, selectedItem: null }, extra);
  };
  const addToPlayer = (name, count, extra) => {   // as a shift-click into the inventory would
    const st = name === "enchanted_book" ? 1 : 64;
    for (const it of player) if (it && it.name === name && it.count < st && count) { const m = Math.min(count, st - it.count); it.count += m; count -= m; }
    for (let k = 0; k < 36 && count; k++) if (!player[k]) { const m = Math.min(count, st); player[k] = mk(name, m, extra); count -= m; }
    return count;
  };
  bot.openContainer = async block => {
    const c = chests[block.position.toString().replace(/[() ]/g, "")];
    const top = c.items;
    const w = windowOf(top, { type: "minecraft:generic_9x3", title: JSON.stringify({ text: c.title || "Chest" }) });
    w.kind = "chest"; bot.currentWindow = w; return w;
  };
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow;
    // Plain clicks in the merchant window: take ONE result onto the cursor, put it down.
    if (mode === 0 && w.kind === "merchant") {
      if (slot === 2 && !w.selectedItem && !ignoreTrades) {
        const o = current(w);
        if (o) { w.selectedItem = mk("enchanted_book", 1, { components: offer(o).outputItem.components }); tradeOnce(w, o); }
      } else if (slot >= w.inventoryStart && w.selectedItem && !w.slots[slot]) { w.slots[slot] = w.selectedItem; w.selectedItem = null; }
      return;
    }
    assert.equal(mode, 1);
    if (w.kind === "chest") {
      const it = w.slots[slot]; if (!it) return;
      if (slot < w.inventoryStart) { const left = addToPlayer(it.name, it.count, it.components ? { components: it.components } : undefined); if (left) it.count = left; else w.slots[slot] = null; }
      else { const top = w.inventoryStart; for (let s = 0; s < top && it.count; s++) if (!w.slots[s]) { w.slots[s] = { ...it }; it.count = 0; } if (!it.count) w.slots[slot] = null; }
      return;
    }
    // Merchant: shift-clicking the result repeats the trade while the payment covers it. Like
    // vanilla, once the chosen offer is used up the result moves on to another offer the
    // payment covers.
    if (slot === 0 || slot === 1) {   // payment back into the inventory, as far as it fits
      const it = w.slots[slot]; if (!it) return;
      const left = addToPlayer(it.name, it.count); if (left) it.count = left; else w.slots[slot] = null;
      return;
    }
    if (slot !== 2 || ignoreTrades) return;
    for (let o = current(w); o; o = current(w)) {
      if (addToPlayer("enchanted_book", 1, { components: offer(o).outputItem.components })) break;
      tradeOnce(w, o);
    }
  };
  const covers = (w, o) => w.slots[0] && w.slots[0].count >= o.price && w.slots[1] && w.slots[1].count >= 1 && (o.uses || 0) < (o.max || 12);
  const current = w => (w.offer && covers(w, w.offer)) ? w.offer : (w.offers || []).find(o => covers(w, o)) || null;
  const showResult = w => { const o = current(w); w.slots[2] = o ? mk("enchanted_book", 1, { components: offer(o).outputItem.components }) : null; };
  function tradeOnce(w, o) {
    w.slots[0].count -= o.price; w.slots[1].count -= 1; o.uses = (o.uses || 0) + 1; w.trades++;
    if (!w.slots[0].count) w.slots[0] = null; if (w.slots[1] && !w.slots[1].count) w.slots[1] = null;
    showResult(w);
  }
  bot.closeWindow = w => {
    if (w.kind === "merchant") w.slots[2] = null;
    // Like the server: what doesn't fit back in the inventory falls on the ground.
    if (w.kind === "merchant") for (const s of [0, 1]) if (w.slots[s]) { const left = addToPlayer(w.slots[s].name, w.slots[s].count); if (left) bot.dropped.push(`${left} ${w.slots[s].name}`); w.slots[s] = null; }
    bot.currentWindow = null;
  };
  bot._client = new EventEmitter();
  bot._client.write = (name, data) => {
    if (name !== "select_trade") return;
    const w = bot.currentWindow, o = w.offers[data.slot]; w.offer = o;
    // The server moves up to a stack of each payment item into slots 0 and 1.
    for (const [slot, name] of [[0, "emerald"], [1, "book"]]) {
      let want = 64 - (w.slots[slot]?.count || 0);
      for (let k = 0; k < 36 && want; k++) { const it = player[k]; if (it && it.name === name) { const m = Math.min(want, it.count); it.count -= m; want -= m; if (!it.count) player[k] = null; w.slots[slot] = w.slots[slot] ? { ...w.slots[slot], count: w.slots[slot].count + m } : mk(name, m); } }
    }
    showResult(w);
  };
  bot.activateEntity = entity => {
    const v = entity.v;
    setImmediate(() => {
      const w = windowOf([null, null, null], { type: "minecraft:merchant", id: 7, kind: "merchant", trades: 0, offers: v.offers.map(o => ({ ...o })) });
      v.window = w; bot.currentWindow = w;
      bot._client.emit("open_window", { windowId: 7 });
      bot._client.emit("trade_list", { windowId: 7, trades: v.offers.map(o => offer(o)) });
      w.offers.forEach((o, i) => { o.uses = v.offers[i].uses; });
      w.offer = null;
      // keep the villager's stock in sync with what the window does
      w.offers = v.offers;
      bot.emit("windowOpen", w);
    });
  };
  bot.entities = {};
  villagers.forEach((v, i) => {
    const e = { id: 100 + i, uuid: `v${i}`, name: "villager", position: new Vec3(...v.at), height: 1.95, metadata: [null, null, false, { villagerType: 0, villagerProfession: v.profession ?? 9, level: 1 }], v };
    bot.entities[e.id] = e;
  });
  bot.pathfinder = { goto: async g => { bot.walks.push(g); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5 + (g.r ? 0 : 0)); }, setGoal() {} };
  bot.player = player;
  return bot;
}
const walkOf = bot => goal => bot.pathfinder.goto(goal);
const count = (bot, name) => bot.inventory.items().filter(i => i.name === name).reduce((n, i) => n + i.count, 0);
const stack = (name, n) => ({ name, count: n, type: ID[name], stackSize: 64 });
const sum = (c, name) => c.items.filter(i => i && i.name === name).reduce((n, i) => n + i.count, 0);
function db() { const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"); return d; }

test("book names and enchantments from an offer", () => {
  const bot = world({});
  const o = parseOffers(bot, { trades: [offer({ ench: "unbreaking", level: 3, price: 20 })] })[0];
  const nameOf = books.enchantNamer();
  assert.deepEqual(books.storedEnchants(o.out.raw, nameOf), [{ id: "unbreaking", name: "Unbreaking", level: 3, max: 3 }]);
  assert.equal(books.bookLabel(books.storedEnchants(o.out.raw, nameOf)), "Unbreaking III");
  assert.equal(books.displayName("binding_curse"), "Curse of Binding");
  assert.ok(wantedFor(o, [{ name: "Unbreaking", minLevel: 3, maxPrice: 20 }], nameOf));
  assert.equal(wantedFor(o, [{ name: "Unbreaking", minLevel: 3, maxPrice: 19 }], nameOf), null, "over the price limit");
  assert.equal(wantedFor(o, [{ name: "Mending", minLevel: 1, maxPrice: 64 }], nameOf), null);
  // The server's own registry order wins when we saw it.
  assert.equal(books.enchantNamer(["mending"])(0), "mending");
});

test("a run from chests: buys only wanted books, books into the chest named after the enchantment, leftovers back", async () => {
  const em = { items: [stack("emerald", 64), stack("emerald", 64)].concat(Array(25).fill(null)), title: "Emeralds" };
  const bk = { items: [stack("book", 20)].concat(Array(26).fill(null)), title: "Books" };
  const mend = { items: Array(27).fill(null), title: "Mending" };
  const other = { items: Array(27).fill(null), title: "Unbreaking" };
  const vs = [
    { at: [10, 64, 0], offers: [{ ench: "mending", price: 30, max: 3 }] },
    { at: [12, 64, 0], offers: [{ ench: "sharpness", level: 2, price: 10 }] },
    { at: [14, 64, 0], offers: [{ ench: "mending", price: 60, max: 3 }] }   // too expensive
  ];
  const bot = world({ inventory: [["bread", 5]], chests: { "0,64,5": em, "2,64,5": bk, "14,64,4": mend, "16,64,4": other }, villagers: vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Mending", maxPrice: 40 }], carryEmeralds: 128, carryBooks: 16 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s });
  assert.equal(r.bought, 3, says.join("\n")); assert.equal(r.spent, 90); assert.equal(r.booksUsed, 3); assert.equal(r.noTrade, 2);
  assert.equal(mend.items.filter(Boolean).length, 3); assert.equal(other.items.filter(Boolean).length, 0);
  assert.equal(sum(em, "emerald"), 128 - 90, "leftover emeralds back"); assert.equal(sum(bk, "book"), 17, "leftover books back");
  assert.equal(count(bot, "enchanted_book"), 0);
});

test("villagers that Librarian reroll is still working on are left alone, also when that starts during a run", async t => {
  const was = globalThis.TorikBotShared; t.after(() => { globalThis.TorikBotShared = was; });
  const busy = new Set([10]); globalThis.TorikBotShared = { librarianReroll: { working: p => busy.has(p.x) } };
  const make = () => {
    const vs = [10, 12, 14].map(x => ({ at: [x, 64, 0], offers: [{ ench: "mending", price: 5, max: 1 }] }));
    const em = { items: [stack("emerald", 64)].concat(Array(26).fill(null)), title: "Emeralds" }, bk = { items: [stack("book", 20)].concat(Array(26).fill(null)), title: "Books" }, mend = { items: Array(27).fill(null), title: "Mending" };
    return { em, bot: world({ chests: { "0,64,5": em, "2,64,5": bk, "14,64,4": mend }, villagers: vs }), uses: () => vs.map(v => v.offers[0].uses || 0) };
  };
  const s = store.create(db()), cfg = s.setConfig({ wanted: [{ name: "Mending", maxPrice: 40 }], carryEmeralds: 64, carryBooks: 16, offerCacheMinutes: 0 }), run = (w, says) => runCycle({ bot: w.bot, cfg, goals, walk: walkOf(w.bot), say: t => { says.push(t); if (/bought 1/.test(t)) busy.add(12); }, store: s });
  let w = make(), says = [], r = await run(w, says);
  assert.deepEqual(w.uses(), [0, 0, 1], says.join("\n")); assert.match(r.message, /1 still being rerolled/); assert.ok(says.some(t => /leaving 1 villager alone/.test(t)));
  // None is free: no error, nothing bought, and the emeralds go back.
  busy.add(14); w = make(); says = []; r = await run(w, says);
  assert.equal(r.bought, 0); assert.deepEqual(w.uses(), [0, 0, 0]); assert.equal(sum(w.em, "emerald"), 64);
  assert.equal((await scan({ bot: w.bot, cfg, goals, walk: walkOf(w.bot) })).librarians.length, 0);
});

test("storage network: the storage bot brings emeralds and books to the Bring-To chest; books go to the dumpchest", async () => {
  const bring = { items: Array(27).fill(null), title: "Bring" };
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (40,64,0,'dropoff','Drop','dumpchest',1)").run();
  const asked = [];
  const storage = { stock: name => ({ emerald: 500, book: 5 })[name] || 0,
    deliver: (name, n) => { asked.push([name, n]); return { destination: { id: 9, name: "Bring", x: 30, y: 64, z: 0 }, wait: async () => { const slot = bring.items.findIndex(x => !x); bring.items[slot] = stack(name, n); return { delivered: n, failed: [] }; } }; } };
  const vs = [{ at: [10, 64, 0], offers: [{ ench: "unbreaking", level: 3, price: 15, max: 12 }] }];
  const bot = world({ chests: { "30,64,0": bring, "40,64,0": dump }, villagers: vs });
  const s = store.create(d);
  const cfg = s.setConfig({ wanted: [{ name: "Unbreaking", minLevel: 2 }], emeraldSource: "storage", bookSource: "storage", output: "storage", carryEmeralds: 64, carryBooks: 10, returnLeftovers: true });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, storage });
  assert.deepEqual(asked, [["book", 5], ["emerald", 64]], "asks only for what storage has (books first)");
  assert.equal(r.bought, 4); assert.equal(r.spent, 60);
  assert.equal(dump.items.filter(i => i && i.name === "enchanted_book").length, 4);
  assert.equal(sum(dump, "emerald"), 4, "leftover emeralds go back through the dumpchest");
  assert.equal(count(bot, "emerald"), 0);
});

test("look at librarians lists their books without buying", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ ench: "mending", price: 30 }] }, { at: [12, 64, 0], offers: [{ ench: "sharpness", level: 5, price: 50 }] }];
  const bot = world({ villagers: vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "mending" }] });
  const r = await scan({ bot, cfg, goals, walk: walkOf(bot) });
  assert.equal(r.librarians.length, 2);
  assert.equal(r.librarians[0].books[0].book, "Mending"); assert.equal(r.librarians[0].books[0].wanted, true);
  assert.equal(r.librarians[1].books[0].book, "Sharpness V"); assert.equal(r.librarians[1].books[0].wanted, false);
});

test("settings are checked", () => {
  const s = store.create(db());
  assert.throws(() => s.setConfig({ wanted: [{ name: "  " }] }), /isn't an enchantment name/);
  const c = s.setConfig({ wanted: [{ name: "Sharpness", minLevel: 9, maxPrice: 100 }, { name: "sharpness" }, { name: "Blindness III", minLevel: 2 }] });
  assert.deepEqual(c.wanted, [{ name: "Sharpness", minLevel: 5, maxPrice: 64 }, { name: "Blindness", minLevel: 2, maxPrice: 64 }], "level cut off the name, duplicates dropped");
  // Old saved lists ({ enchant: id }) still load, by name.
  const d = db(); d.prepare("INSERT INTO settings VALUES ('librarian_config', ?)").run(JSON.stringify({ wanted: [{ enchant: "binding_curse", minLevel: 1, maxPrice: 20 }] }));
  assert.deepEqual(store.create(d).config().wanted, [{ name: "Curse of Binding", minLevel: 1, maxPrice: 20 }]);
});

// SuperEnchants: custom enchantments are real registry entries; the server sends their names.
const nbtStr = v => ({ type: "string", value: v });
const REG = [...books.ALL.map(id => ({ key: `minecraft:${id}` })),
  { key: "superenchants:blindness", value: { type: "compound", name: "", value: { description: { type: "compound", value: { text: nbtStr("Blindness"), color: nbtStr("red") } }, max_level: { type: "int", value: 3 } } } },
  { key: "superenchants:chain_lightning", value: { type: "compound", name: "", value: { description: nbtStr("{\"translate\":\"enchantment.superenchants.chain_lightning\"}"), max_level: { type: "int", value: 2 } } } }];
const BLIND = books.ALL.length, CHAIN = books.ALL.length + 1;
const blindNamer = () => books.enchantNamer(books.parseRegistry(REG));

test("custom enchantments: names and levels from the server's registry, and lore lines", () => {
  const nameOf = blindNamer();
  const bot = world({});
  const o = parseOffers(bot, { trades: [offer({ id: BLIND, level: 3, price: 20 }), offer({ id: CHAIN, level: 2, price: 9 }), offer({ id: ENCH.mending, price: 9 })] });
  assert.equal(books.bookLabel(books.storedEnchants(o[0].out.raw, nameOf)), "Blindness III");
  assert.equal(books.bookLabel(books.storedEnchants(o[1].out.raw, nameOf)), "Chain Lightning II");
  assert.equal(books.bookLabel(books.storedEnchants(o[2].out.raw, nameOf)), "Mending", "vanilla entries sent without data keep their names");
  assert.ok(wantedFor(o[0], [{ name: "blindness", minLevel: 2, maxPrice: 30 }], nameOf));
  // A plugin that writes the enchantment into the lore instead.
  const lore = { components: [{ type: "lore", data: [{ type: "compound", value: { text: nbtStr("§7Blindness II") } }, nbtStr("Blinds whoever you hit")] }] };
  assert.deepEqual(books.storedEnchants(lore, nameOf).map(e => [e.name, e.level]), [["Blindness", 2]]);
});

function fillWorld({ blindUsed = 15, mendUsed = 0, vs, books: nBooks = 20, chestsExtra = {} }) {
  const em = { items: [stack("emerald", 64), stack("emerald", 64)].concat(Array(25).fill(null)), title: "Emeralds" };
  const bk = { items: [stack("book", nBooks)].concat(Array(26).fill(null)), title: "Books" };
  const filled = (n, title) => ({ items: Array.from({ length: 27 }, (_, i) => i < n ? { name: "enchanted_book", count: 1, type: ID.enchanted_book } : null), title });
  const blind = filled(blindUsed, "Blindness"), mend = filled(mendUsed, "Mending");
  const bot = world({ chests: { "0,64,5": em, "2,64,5": bk, "14,64,4": blind, "16,64,4": mend, ...chestsExtra }, villagers: vs });
  return { bot, em, bk, blind, mend };
}
const used = c => c.items.filter(Boolean).length;

test("fills the enchantment's chest to 66% (Blindness III into Blindness), then moves on to the next", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 3, price: 10, max: 12 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 10, max: 12 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 15, vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }], carryEmeralds: 128, carryBooks: 16 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer() });
  assert.equal(used(blind), 18, `27 slots x 66% = 18: bought 3, not 12\n${says.join("\n")}`);
  assert.equal(used(mend), 9, `then Mending, until the emeralds run out (98 left = 9 trades)\n${says.join("\n")}`);
  assert.equal(r.byBook["Blindness III"], 3);
  assert.equal(s.fills().blindness.used, 18);
  assert.ok(says.some(t => /moving on|next on the list/.test(t)) || used(mend) > 0);
});

test("one at a time: a full chest is skipped, a book nobody sells moves on, a missing chest is reported", async () => {
  const vs = [{ at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 10, max: 4 }] }];
  const { bot, mend } = fillWorld({ blindUsed: 20, vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Sharpness" }, { name: "Silk Touch" }, { name: "Mending" }] });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer() });
  assert.equal(used(mend), 4, says.join("\n"));
  const t = Object.fromEntries(r.targets.map(x => [x.name, x]));
  assert.match(t.Blindness.why, /66% full \(20\/27\)/);
  assert.match(t.Sharpness.why, /no chest named "Sharpness"/);
  assert.ok(r.problems.some(p => /no chest named "Sharpness"/.test(p)));
  assert.equal(count(bot, "enchanted_book"), 0);
});

test("one at a time: sold out for now -> the next book this run", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 1, price: 10, max: 2 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 10, max: 3 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 0, vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }] });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer() });
  assert.equal(used(blind), 2); assert.equal(used(mend), 3, says.join("\n"));
  assert.match(r.targets[0].why, /sold out for now/);
});

test("books running low: asks the crafting plugin; with none at all it waits for the crafted books", async () => {
  const vs = [{ at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 10, max: 4 }] }];
  const { bot } = fillWorld({ vs, books: 3 });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Mending" }], carryBooks: 16, craftBooks: 64 });
  const asked = []; let calls = 0;
  const crafting = { request: (item, n, o) => { asked.push([item, n, o.requester]); return { id: 7 }; }, orderStatus: id => ({ id, status: "queued", made: 0, count: 64 }) };
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), store: s, crafting, nameOf: blindNamer() });
  assert.deepEqual(asked, [["book", 64, "librarian"]]);
  assert.match(r.message, /asked crafting for 64 book/);
  // No books anywhere: the order already open is waited for, then the books come from storage.
  const storageChest = { items: Array(27).fill(null), title: "Storage A" };
  const w3 = fillWorld({ vs: [{ at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 10, max: 4 }] }], books: 0, chestsExtra: { "20,64,0": storageChest } });
  const crafting2 = { request: () => { throw new Error("must not ask twice"); },
    orderStatus: id => { calls++; if (calls >= 2 && !storageChest.items[0]) storageChest.items[0] = stack("book", 64); return { id, status: calls >= 2 ? "done" : "running", made: calls >= 2 ? 64 : 10, count: 64 }; } };
  const storage = { stock: n => sum(storageChest, n), sources: n => sum(storageChest, n) ? [{ chest: { id: 4, x: 20, y: 64, z: 0, name: "Storage A" }, count: sum(storageChest, n) }] : [], reportContents: () => {} };
  const says = [];
  const r2 = await runCycle({ bot: w3.bot, cfg, goals, walk: walkOf(w3.bot), say: t => says.push(t), store: s, crafting: crafting2, storage, nameOf: blindNamer() });
  assert.equal(r2.bought, 4, says.join("\n"));
  assert.ok(says.some(t => /crafting made 64 books/.test(t)));
});

test("waiting for crafted books: it goes as soon as storage has some, not only when the whole order is done (1.4.40)", async () => {
  const chest = { items: Array(27).fill(null), title: "Storage A" }; let calls = 0;
  const { bot } = fillWorld({ vs: [{ at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 10, max: 4 }] }], books: 0, chestsExtra: { "6,64,-6": chest } });
  const s = store.create(db()), says = [], cfg = s.setConfig({ wanted: [{ name: "Mending" }], carryBooks: 16, craftBooks: 64, craftWaitMinutes: 0.3 });
  const crafting = { request: () => ({ id: 7 }), orderStatus: id => { if (++calls === 2) chest.items[0] = stack("book", 34); return { id, status: "running", made: 34, count: 64 }; } };
  const storage = { stock: n => sum(chest, n), sources: n => sum(chest, n) ? [{ chest: { id: 4, x: 6, y: 64, z: -6, name: "Storage A" }, count: sum(chest, n) }] : [], reportContents: () => {} };
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, crafting, storage, nameOf: blindNamer() });
  assert.equal(r.bought, 4, says.join("\n"));
});

test("storage network: the bot takes emeralds and books from the storage chests itself and reports what's left", async () => {
  const s1 = { items: [stack("emerald", 64), stack("emerald", 64), stack("book", 30)].concat(Array(24).fill(null)), title: "Storage A" };
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (40,64,0,'dropoff','Drop','dumpchest',1)").run();
  const reports = [];
  const chestRow = { id: 3, x: 20, y: 64, z: 0, name: "Storage A" };
  const storage = { stock: n => sum(s1, n), sources: n => sum(s1, n) ? [{ chest: chestRow, count: sum(s1, n) }] : [], reportContents: (id, items) => reports.push([id, items.map(i => `${i.count} ${i.name}@${i.slot}`).join(",")]),
    deliver: () => { throw new Error("no Bring-To trips"); } };
  const vs = [{ at: [10, 64, 0], offers: [{ ench: "unbreaking", level: 3, price: 15, max: 3 }] }];
  const bot = world({ chests: { "20,64,0": s1, "40,64,0": dump }, villagers: vs });
  const s = store.create(d);
  const cfg = s.setConfig({ wanted: [{ name: "Unbreaking" }], emeraldSource: "storage", bookSource: "storage", output: "storage", carryEmeralds: 64, carryBooks: 10 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, storage });
  assert.equal(r.bought, 3, says.join("\n"));
  assert.equal(reports.length, 2, "reported the chest after each visit");
  assert.match(reports[1][1], /^64 emerald@1$/, "books taken, one emerald stack left");
  assert.equal(dump.items.filter(i => i && i.name === "enchanted_book").length, 3);
});

test("storage output: buys until storage holds the set number of each enchantment's books", async () => {
  const dump = { items: Array(27).fill(null), title: "dumpchest" };
  const em = { items: [stack("emerald", 64), stack("emerald", 64)].concat(Array(25).fill(null)), title: "Emeralds" };
  const bk = { items: [stack("book", 20)].concat(Array(26).fill(null)), title: "Books" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.exec("CREATE TABLE chest_contents (chest_id INT, slot INT, item_name TEXT, count INT, item_json TEXT)");
  d.prepare("INSERT INTO chests (id,x,y,z,role,name,detected_name,enabled) VALUES (1,40,64,0,'dropoff','Drop','dumpchest',1), (2,50,64,0,'storage','S','',1)").run();
  const json = id => JSON.stringify({ components: [{ type: "stored_enchantments", data: { enchantments: [{ id, level: 1 }] } }] });
  for (let i = 0; i < 8; i++) d.prepare("INSERT INTO chest_contents VALUES (2,?,?,1,?)").run(i, "enchanted_book", json(ENCH.mending));
  const vs = [{ at: [10, 64, 0], offers: [{ ench: "mending", price: 10, max: 12 }] }];
  const bot = world({ chests: { "0,64,5": em, "2,64,5": bk, "40,64,0": dump }, villagers: vs });
  const s = store.create(d);
  const cfg = s.setConfig({ wanted: [{ name: "Mending" }], output: "storage", storageKeep: 10 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s });
  assert.equal(r.bought, 2, `8 in storage, goal 10\n${says.join("\n")}`);
  assert.equal(dump.items.filter(i => i && i.name === "enchanted_book").length, 2);
});

test("a used-up book trade never spills over into the villager's other book trade (the owner: 4 Healthsteal I)", async () => {
  // One librarian sells Blindness (2 left) and Mending (12 left), both for emeralds + a book.
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 3, price: 10, max: 2 }, { id: ENCH.mending, price: 10, max: 12 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 0, vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }], output: "chest", fillPercent: 100 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer() });
  assert.equal(used(blind), 2, says.join("\n"));
  assert.equal(r.bought, 2);
  assert.equal(vs[0].offers[1].uses || 0, 0, "no Mending bought");
  assert.equal(count(bot, "enchanted_book"), 0);
});

test("leftover payment goes back into the inventory before the trade window closes; nothing is dropped (the owner)", async () => {
  const { tradeVillager } = require("../src/villagers");
  // 33 slots of junk, a stack of emeralds and 10 books: 1 slot free.
  const inventory = [...Array.from({ length: 33 }, () => ["wheat", 64]), ["emerald", 64], ["book", 10]];
  const bot = world({ inventory, villagers: [{ at: [1, 64, 0], offers: [{ ench: "mending", price: 1, max: 12 }] }] });
  const entity = bot.entities[100];
  const r = await tradeVillager(bot, entity, { match: () => true });
  assert.deepEqual(bot.dropped, [], `dropped ${bot.dropped.join(", ")}`);
  assert.equal(r.status, "full");
  assert.equal(count(bot, "enchanted_book"), r.trades);
  assert.ok(r.trades >= 1);
  assert.equal(count(bot, "emerald") + r.trades, 64);
  assert.equal(count(bot, "book") + r.trades, 10);
});

test("several enchantments in one run (the owner: Mending and Blindness), each book into its own chest", async () => {
  // One librarian sells both; another sells Mending too. Plenty of emeralds and books.
  const vs = [{ at: [10, 64, 0], offers: [{ id: ENCH.mending, price: 5, max: 3 }, { id: BLIND, level: 3, price: 5, max: 4 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 5, max: 2 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 0, vs, books: 20 });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }], carryEmeralds: 128, carryBooks: 16 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer() });
  assert.equal(r.byBook["Blindness III"], 4, says.join("\n"));
  assert.equal(r.byBook["Mending"], 5, says.join("\n"));
  const ids = c => c.items.filter(Boolean).map(i => i.components?.[0]?.data?.enchantments?.[0]?.id);
  assert.deepEqual(ids(blind), [BLIND, BLIND, BLIND, BLIND], "only Blindness in the Blindness chest");
  assert.deepEqual(ids(mend), Array(5).fill(ENCH.mending), "only Mending in the Mending chest");
  assert.equal(count(bot, "enchanted_book"), 0);
});

test("perRun 1 still works down the list one at a time; a restock run (only) checks just those chests", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: ENCH.mending, price: 5, max: 3 }, { id: BLIND, level: 3, price: 5, max: 4 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 0, vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }], perRun: 1 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer(), only: new Set(["mending"]) });
  assert.equal(r.byBook["Mending"], 3, says.join("\n"));
  assert.equal(r.byBook["Blindness III"], undefined);
  assert.equal(blind.items.filter(Boolean).length, 0);
  assert.equal(mend.items.filter(Boolean).length, 3);
  assert.ok(!says.some(t => /"Blindness" chest/.test(t)), "never opened the Blindness chest");
});

test("anvil rush (the owner, 2026-12-17): the book the anvil waits for goes first, and its missing count is bought even past the chest goal", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 3, price: 5, max: 6 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 5, max: 6 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 0, mendUsed: 18, vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }] });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer(), rush: [{ name: "Mending", level: 1, n: 2, who: "Auto anvil" }], keepSupplies: true });
  assert.equal(used(mend), 20, `18/27 is the 66% goal, but the anvil is 2 short\n${says.join("\n")}`);
  const firstBuy = says.findIndex(t => /bought \d+ /.test(t));
  assert.match(says[firstBuy], /Mending/, `Mending bought before Blindness\n${says.join("\n")}`);
  assert.equal(r.byBook["Blindness III"], 6);
  assert.ok(count(bot, "emerald") > 0, "rush keeps the emeralds for the next run");
});

test("librarians' offers are remembered: the next run walks straight to the seller", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 3, price: 5, max: 2 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 2, max: 40 }] }];
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Mending" }], fillCacheMinutes: 0 });
  const w1 = fillWorld({ blindUsed: 0, vs });
  const r1 = await runCycle({ bot: w1.bot, cfg, goals, walk: walkOf(w1.bot), store: s, nameOf: blindNamer() });
  assert.ok(r1.visited >= 1);
  assert.ok(Object.keys(s.offerCache()).length >= 1, "offers saved");
  const w2 = fillWorld({ blindUsed: 0, mendUsed: 0, vs });
  const says = [];
  const r2 = await runCycle({ bot: w2.bot, cfg, goals, walk: walkOf(w2.bot), say: t => says.push(t), store: s, nameOf: blindNamer() });
  assert.ok(says.some(t => /remembers what/.test(t)), says.join("\n"));
  assert.ok(!says.some(t => /sells Blindness|nothing on your list/.test(t)), `the Blindness librarian isn't opened again\n${says.join("\n")}`);
  assert.ok(r2.byBook["Mending"] > 0, says.join("\n"));
});

test("walking back takes the shortest stretch of the route (the owner: 1226 steps back from storage)", () => {
  const { Vec3 } = require("vec3");
  const { pickRoute } = require("../src/trail");
  // hall (0) -> storage (10) -> 300 points of villager visits around the hall -> storage (10) again
  const pts = [];
  for (let i = 0; i <= 10; i++) pts.push(new Vec3(i, 64, 0));
  for (let i = 0; i < 300; i++) pts.push(new Vec3(i % 3, 64, 1 + (i % 2)));
  for (let i = 0; i <= 10; i++) pts.push(new Vec3(i, 64, 0));
  const { k, j } = pickRoute(pts, new Vec3(10, 64, 0), new Vec3(0, 64, 0));
  assert.ok(Math.abs(j - k) <= 12, `route of ${Math.abs(j - k)} steps`);
});

test("anvil needs: waiting Auto anvil orders and kits anvil jobs, only while the anvil runs", () => {
  const d = db(), s = store.create(d);
  const put = (k, v) => d.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
  put("anvil_orders", [{ id: 1, name: "Fortune", status: "waiting", message: "not enough Fortune books yet: 23 more Fortune VI needed (the librarian job buys more); looking again in 10 min" },
    { id: 2, name: "Sharpness", status: "running", message: "book 1 of 2" }]);
  put("kits_books", { "9:fortune:7": { name: "Fortune", status: "waiting", message: "not enough Fortune books yet: 5 more Fortune III needed (the librarian job buys more)" } });
  assert.deepEqual(s.anvilNeeds(), [], "anvil and kits off: no rush");
  put("kits_running", true);
  assert.deepEqual(s.anvilNeeds(), [{ name: "Fortune", level: 3, n: 5, who: "Kits" }], "kits alone counts");
  put("anvil_running", true);
  assert.deepEqual(s.anvilNeeds(), [{ name: "Fortune", level: 6, n: 23, who: "Auto anvil" }, { name: "Fortune", level: 3, n: 5, who: "Kits" }]);
});

// 1.4.39: kits' books first and exactly, then the anvil's, then the chests; and back after a full bag.
const kitsNeed = (name, level, n, more = {}) => ({ name, level, n, ones: n * 2 ** (level - 1), who: "Kits", waited: true, at: 1, ...more });
const boughtLines = says => says.map(t => /bought (\d+) (.+?) at /.exec(t)).filter(Boolean).map(m => `${m[1]} ${m[2]}`);
test("exactly what kits wait for comes first, then the anvil's, then the chests are filled", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 3, price: 1, max: 40 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 1, max: 40 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 0, mendUsed: 0, vs, books: 64 });
  const s = store.create(db()), says = [];
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }], carryBooks: 64 });
  const rush = [{ name: "Blindness", level: 3, n: 4, who: "Auto anvil" }, kitsNeed("Mending", 1, 3), kitsNeed("Blindness", 1, 1, { waited: false })];
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer(), rush, needs: () => rush, keepSupplies: true });
  assert.deepEqual(boughtLines(says).slice(0, 3), ["3 Mending", "4 Blindness III", "1 Blindness III"], says.join("\n"));
  assert.deepEqual([used(blind), used(mend)], [18, 18], "then both to 66%");
});
test("books of a higher level than asked: only as many as cover it; a restock of something else gets the kits' books too", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 3, price: 1, max: 40 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 1, max: 40 }] }];
  const { bot, blind, mend } = fillWorld({ blindUsed: 20, mendUsed: 17, vs });
  const s = store.create(db()), says = [], cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }] }), rush = [{ ...kitsNeed("Blindness", 2, 5) }];
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer(), only: new Set(["mending"]), rush, needs: () => rush });
  assert.deepEqual(boughtLines(says), ["3 Blindness III", "1 Mending"], says.join("\n"));   // 10 in level I books = 2.5 books of level III
  assert.deepEqual([used(blind), used(mend)], [23, 18]);
});
test("a kit that starts waiting while chests are filled goes next, once", async () => {
  const offers = [{ id: BLIND, level: 1, price: 1, max: 2 }];
  const vs = [{ at: [10, 64, 0], offers }, { at: [11, 64, 0], offers: [{ ...offers[0] }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 1, max: 40 }] }];
  const { bot, mend } = fillWorld({ blindUsed: 0, mendUsed: 20, vs });
  const s = store.create(db()), says = [], cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }] });
  const needs = () => boughtLines(says).length ? [kitsNeed("Mending", 1, 2)] : [];
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer(), rush: [], needs });
  assert.deepEqual(boughtLines(says), ["2 Blindness I", "2 Mending", "2 Blindness I"], says.join("\n"));
  assert.equal(used(mend), 22);
});
test("emeralds kept for kits: the anvil's books stop at the limit in the middle of a run, kits' books go on to the floor (1.4.41)", async () => {
  const run = async (total, rush) => {
    const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 1, price: 10, max: 40 }] }, { at: [12, 64, 0], offers: [{ id: ENCH.mending, price: 10, max: 40 }] }];
    const { bot, blind, mend } = fillWorld({ blindUsed: 0, mendUsed: 0, vs }), s = store.create(db()), says = [];
    const cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }], hardEmeraldFloor: 100, kitsEmeralds: 50 });
    const spent = () => says.map(t => /bought (\d+) /.exec(t)).filter(Boolean).reduce((n, m) => n + 10 * m[1], 0);
    const spare = forKits => require("../src/floors").spare(cfg, total - spent(), forKits, "anvil rush");
    const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer(), rush, needs: () => rush, spare });
    return { got: [used(blind), used(mend)], says: says.join("\n"), r };
  };
  const anvil = { name: "Blindness", level: 1, n: 9, who: "Auto anvil" };
  const a = await run(185, [anvil, kitsNeed("Mending", 1, 1)]); assert.deepEqual(a.got, [2, 1], a.says); assert.match(a.says, /emeralds left are kept/);
  const b = await run(135, [anvil, kitsNeed("Mending", 1, 9)]); assert.deepEqual(b.got, [0, 3], b.says);
});
test("kits' books nobody sells don't hold the others up", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 1, price: 1, max: 3 }] }];
  const { bot, blind } = fillWorld({ blindUsed: 0, mendUsed: 0, vs });
  const s = store.create(db()), says = [], cfg = s.setConfig({ wanted: [{ name: "Blindness" }, { name: "Mending" }] }), rush = [kitsNeed("Mending", 1, 2)];
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer(), rush, needs: () => rush });
  assert.equal(used(blind), 3, says.join("\n"));
});
test("a full bag: it puts the books away and goes back to the same librarian for the rest", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: ENCH.mending, price: 1, max: 40 }] }];
  const { bot, mend } = fillWorld({ mendUsed: 0, vs });
  for (let i = 0; i < 26; i++) bot.player[10 + i] = { name: "bread", count: 64, type: 999, stackSize: 64 };   // 10 slots left
  const s = store.create(db()), says = [], cfg = s.setConfig({ wanted: [{ name: "Mending" }], keepFreeSlots: 2 });
  await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, nameOf: blindNamer() });
  assert.equal(used(mend), 18, says.join("\n"));
  assert.ok(boughtLines(says).length >= 2); assert.deepEqual(bot.dropped, []);
});
test("kits_needs (Kits 1.1.42) is read instead of the messages, also when nothing is missing", () => {
  const d = db(), s = store.create(d), put = (k, v) => d.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
  put("kits_running", true);
  put("kits_books", { "9:fortune:7": { name: "Fortune", status: "waiting", message: "not enough Fortune books yet: 5 more Fortune III needed" } });
  put("kits_needs", { at: 5, books: [{ name: "Protection", level: 4, n: 3, ones: 24, waited: true }, { name: "Overload", level: 1, n: 2, ones: 2, waited: false }] });
  assert.deepEqual(s.anvilNeeds(), [{ name: "Protection", level: 4, n: 3, who: "Kits", ones: 24, waited: true, at: 5 }, { name: "Overload", level: 1, n: 2, who: "Kits", ones: 2, waited: false, at: 5 }]);
  put("kits_needs", { at: 6, books: [] }); assert.deepEqual(s.anvilNeeds(), []);
});

test("villagers sent again with new entities (the owner: 'the villager is gone' after a skin change) still trade", async () => {
  const vs = [{ at: [10, 64, 0], offers: [{ id: BLIND, level: 3, price: 5, max: 3 }] }];
  const { bot, blind } = fillWorld({ blindUsed: 0, vs });
  const s = store.create(db());
  const cfg = s.setConfig({ wanted: [{ name: "Blindness" }] });
  const says = [];
  const resend = () => {   // every villager entity goes away and comes back with a new id
    for (const [id, e] of Object.entries(bot.entities)) { e.isValid = false; delete bot.entities[id]; const n = { ...e, id: e.id + 1000, uuid: `${e.uuid}-new`, isValid: true }; bot.entities[n.id] = n; }
  };
  const say = t => { says.push(t); if (/villagers? to try/.test(t)) resend(); };
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say, store: s, nameOf: blindNamer() });
  assert.equal(r.failed, 0, says.join("\n"));
  assert.equal(r.byBook["Blindness III"], 3, says.join("\n"));
  assert.equal(blind.items.filter(Boolean).length, 3);
});

test("a full inventory and a full dumpchest (the owner: carrying 1600 emeralds): leftovers go into storage chests, then it trades", async () => {
  // Storage A holds emeralds and books and has room; the dumpchest is full of cobblestone.
  const s1 = { items: [stack("emerald", 64), stack("book", 30)].concat(Array(25).fill(null)), title: "Storage A" };
  const dump = { items: Array.from({ length: 27 }, () => ({ name: "wheat", count: 64, type: ID.wheat, stackSize: 64 })), title: "dumpchest" };
  const d = db();
  d.exec("CREATE TABLE chests (id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  d.prepare("INSERT INTO chests (x,y,z,role,name,detected_name,enabled) VALUES (40,64,0,'dropoff','Drop','dumpchest',1)").run();
  const chestRow = { id: 3, x: 20, y: 64, z: 0, name: "Storage A" };
  const storage = { stock: n => sum(s1, n), sources: n => sum(s1, n) ? [{ chest: chestRow, count: sum(s1, n) }] : [], reportContents: () => {}, deliver: () => { throw new Error("no"); } };
  const vs = [{ at: [10, 64, 0], offers: [{ ench: "unbreaking", level: 3, price: 15, max: 3 }] }];
  // 25 emerald stacks, 1 book stack, 9 bread: 1 slot free.
  const inventory = [...Array.from({ length: 25 }, () => ["emerald", 64]), ["book", 40], ...Array.from({ length: 9 }, () => ["bread", 64])];
  const unb = { items: Array(27).fill(null), title: "Unbreaking" };
  const bot = world({ inventory, chests: { "20,64,0": s1, "40,64,0": dump, "16,64,4": unb }, villagers: vs });
  const s = store.create(d);
  const cfg = s.setConfig({ wanted: [{ name: "Unbreaking" }], emeraldSource: "storage", bookSource: "storage", output: "chest", carryEmeralds: 1600, carryBooks: 40 });
  const says = [];
  const r = await runCycle({ bot, cfg, goals, walk: walkOf(bot), say: t => says.push(t), store: s, storage });
  assert.ok(says.some(t => /straight into the storage chests/.test(t)), says.join("\n"));
  assert.ok(sum(s1, "emerald") > 64, "leftover emeralds went into Storage A");
  assert.equal(unb.items.filter(Boolean).length, 3, "books in the Unbreaking chest");
  assert.ok(says.some(t => /to keep 10 slots free/.test(t)), "took fewer emeralds back\n" + says.join("\n"));
  assert.equal(r.bought, 3, says.join("\n"));
});
