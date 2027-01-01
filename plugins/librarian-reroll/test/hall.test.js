// Real bots in a small villager hall: rerolling, locking, supplies, several bots, restarts.
const test = require("node:test"), assert = require("node:assert");
const { Vec3 } = require("vec3");
const { createHallWorld, cellAt, Y } = require("./support/world");
const { loadPlugin, until } = require("./support/plugin");
const SUPPLY = "1,65,-1", ONE = { enchants: ["mending", "silk_touch", "infinity", "flame"], sold: ["mending", "silk_touch", "infinity", "flame"] }, ANY = { settings: { price: "any" } };
const LIMIT = { timeout: Number(process.env.LIMIT) || 110000 };
async function start(t, { world = {}, villagers = [0, 1], items = [["lectern", 5], ["paper", 64], ["paper", 64], ["emerald", 64], ["iron_axe", 1]], plugin = {}, bots = 1, go = true } = {}) {
  const w = await createHallWorld(world); for (const v of villagers) Array.isArray(v) ? w.addVillager(...v) : w.addVillager(v);
  const p = loadPlugin({ bots: Array.from({ length: bots }, (_, i) => ({ id: i + 1, name: `Tester${i + 1}` })), ...plugin });
  t.after(async () => { if (process.env.SHOW) console.log(p.logs, p.lines.map(l => l.text), JSON.stringify((await p.view().catch(() => null))?.halls), w.log.swaps, w.log.why); await p.close(); w.close(); });
  const joined = []; for (let i = 1; i <= bots; i++) { const bot = await w.join(`Tester${i}`, new Vec3(1.5 + i, Y, 0.5), items); p.join(bot, i); w.introduce(bot); joined.push(bot); }
  if (go) { assert.equal((await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 })).status, 200); for (let i = 1; i <= bots; i++) assert.equal((await p.call("POST", `/librarian-reroll/bots/${i}/start`, {})).status, 200); }
  return { w, p, bot: joined[0], hall: async () => (await p.view()).halls[0] };
}
const KIT4 = [["lectern", 4], ["cobblestone", 16], ["paper", 64], ["paper", 64], ["emerald", 64], ["emerald", 64], ["iron_axe", 1], ["iron_pickaxe", 1]], fronts = i => cellAt(i).lectern;
const books = w => w.villagers.filter(v => v.xp).map(v => v.book?.ench);

const finished = p => async () => (await p.view()).bots.every(b => b.hall === null);
const spotAt = (h, i) => h.spots.find(s => s.id === Object.values(cellAt(i).villager).join(","));

test("fills a small hall with different books and locks each one", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1, 2, 3], world: ONE, plugin: ANY });
  await until(finished(p), 100000, "the job to finish");
  assert.deepEqual(books(w).sort(), ["flame", "infinity", "mending", "silk_touch"]); assert.equal(w.log.brokeTraded, 0);
  const h = await hall(); assert.equal(h.found, 4); assert.deepEqual(h.missing, []); assert.ok(h.spots.every(s => s.state === "locked"));
  assert.ok(w.villagers.every(v => v.lectern), "every villager keeps its lectern"); assert.equal(w.log.trades.length, 4, "one trade each");
});

test("never touches villagers that were traded with, and doesn't want their books again", LIMIT, async t => {
  const w0 = { ...ONE, hall: {} }, book = (ench, level, price) => ({ ench, level, price });
  const { w, p, bot, hall } = await start(t, { villagers: [1], world: w0, plugin: ANY, go: false });
  // One sells Mending already; one is only good for paper; both have their lectern and were traded with.
  for (const i of [0, 2]) { const l = cellAt(i).lectern; w.set(l.x, l.y, l.z, "lectern", { facing: "south" }); }
  const mend = w.addVillager(0, { job: "librarian", xp: 2 }), paper = w.addVillager(2, { job: "librarian", xp: 12, level: 2 }), index = w.list.findIndex(e => e.id === "mending");
  mend.offers = [{ pay: "emerald", price: 20, gives: "enchanted_book", also: "book", uses: 1, max: 12, rawOut: { present: true, itemCount: 1, itemId: w.registry.itemsByName.enchanted_book.id, addedComponentCount: 1, removedComponentCount: 0, components: [{ type: "stored_enchantments", data: { enchantments: [{ id: index, level: 1 }] } }], removeComponents: [] } }];
  paper.offers = [{ pay: "paper", price: 24, gives: "emerald", uses: 3, max: 16 }]; const kept = [JSON.stringify(mend.offers), JSON.stringify(paper.offers)];
  await until(() => Object.values(bot.entities).filter(e => e.name === "villager" && e.metadata?.length).length >= 2, 5000, "the bot to see them");
  await p.call("POST", "/librarian-reroll/halls", { bot: 1 }); await p.call("POST", "/librarian-reroll/bots/1/start", {});
  await until(async () => [0, 1, 2].every(((h) => i => spotAt(h, i)?.state === "locked")(await hall())), 90000, "all three to be known");
  assert.equal(w.log.brokeTraded, 0); assert.deepEqual([JSON.stringify(mend.offers), JSON.stringify(paper.offers)], kept);
  assert.notEqual(w.villagers[0].book.ench, "mending"); const h = await hall(); assert.equal(spotAt(h, 0).state, "locked"); assert.equal(spotAt(h, 0).book, "Mending"); assert.equal(spotAt(h, 2).state, "locked"); assert.equal(h.found, 2);
});

test("keeps what it found until there is something to lock it with, and gets that from the chest", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0], items: [], plugin: ANY, world: { ...ONE, chests: { [SUPPLY]: { title: "Librarian supplies", items: [["lectern", 2], ["stone_axe", 1]] } } } });
  await until(async () => spotAt(await hall(), 0)?.state === "found" && /waits for/.test(spotAt(await hall(), 0).why), 60000, "a book, held");
  const held = JSON.stringify(w.villagers[0].offers), swaps = w.log.swaps; await new Promise(r => setTimeout(r, 4000)); assert.equal(w.log.swaps, swaps, "left alone"); assert.equal(JSON.stringify(w.villagers[0].offers), held); assert.equal(w.villagers[0].xp, 0);
  // Supplies arrive. (It looks again after two minutes; a restart looks at once.)
  const Item = require("prismarine-item")(w.registry), chest = w.chests[SUPPLY].slots; for (const [i, n, c] of [[5, "paper", 64], [6, "emerald", 64], [7, "book", 3]]) chest[i] = new Item(w.registry.itemsByName[n].id, c);
  await p.call("POST", "/librarian-reroll/bots/1/stop"); await p.call("POST", "/librarian-reroll/bots/1/start", {});
  await until(async () => spotAt(await hall(), 0)?.state === "locked", 40000, "the lock"); assert.equal(w.villagers[0].offers.length, 2); assert.equal(w.log.swaps, swaps);
});

test("tells other plugins which villagers are still being rerolled", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1], items: [], go: false, world: ONE, plugin: ANY }), at = i => { const v = cellAt(i).villager; return { x: v.x + 0.5, y: v.y, z: v.z + 0.5 }; }, works = i => p.shared.librarianReroll.working(at(i));
  await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 }); assert.equal((await hall()).spots.length, 2); assert.equal(works(0), false, "nobody rerolls here");
  await p.call("POST", "/librarian-reroll/bots/1/start", {}); assert.equal(works(0), true); assert.equal(works(1), true); assert.equal(works(5), false, "no villager there");
  await p.call("POST", "/librarian-reroll/bots/1/stop", {}); assert.equal(works(0), false, "stopped by hand"); assert.equal(w.log.trades.length, 0);
});

test("a hall in another world than the storage doesn't use it, and one of a base on its own uses that base's", LIMIT, async t => {
  const main = [], own = [], api = calls => ({ sources: item => { calls.push(item); return ["lectern", "paper", "stone_axe"].includes(item) ? [{ chest: { id: 1, x: 1, y: 65, z: -1, name: "S" }, count: 9 }] : []; }, stock: () => 9, reportContents() {} }), shared = { storage: api(main) };
  const { w, p } = await start(t, { villagers: [0], items: [], bots: 1, go: false, world: { ...ONE, chests: { [SUPPLY]: { items: [["lectern", 6], ["paper", 64], ["paper", 64], ["stone_axe", 1]] } } }, plugin: { ...ANY, shared } });
  p.db.prepare("INSERT INTO settings(key,value) VALUES('librarian_reroll_storage_in', ?)").run(JSON.stringify("the_end"));   // the storage bot is in the End, the hall isn't
  const swaps = () => w.log.swaps, chest = () => w.chests[SUPPLY].slots.filter(i => i?.name === "lectern").reduce((n, i) => n + i.count, 0);
  await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 }); await p.call("POST", "/librarian-reroll/bots/1/start", {}); await new Promise(r => setTimeout(r, 7000));
  assert.deepEqual(main, []); assert.equal(chest(), 6); await p.call("POST", "/librarian-reroll/bots/1/stop");
  shared.storages = { of: id => id === 1 ? api(own) : null }; await p.call("POST", "/librarian-reroll/bots/1/start", {});
  await until(() => chest() < 6, 40000, "its own storage"); assert.ok(own.includes("lectern")); assert.deepEqual(main, []);
});

test("sells paper to locked librarians when it needs emeralds", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [], go: false, items: [["paper", 64], ["paper", 64], ["paper", 64], ["paper", 64], ["paper", 64], ["paper", 64]], world: ONE });
  const l = cellAt(0).lectern; w.set(l.x, l.y, l.z, "lectern", { facing: "south" }); const l2 = cellAt(1).lectern; w.set(l2.x, l2.y, l2.z, "lectern", { facing: "north" });
  const seller = w.addVillager(0, { job: "librarian", xp: 2 }); seller.offers = [{ pay: "paper", price: 24, gives: "emerald", uses: 0, max: 16 }];
  let v; do { if (v) w.remove(v); v = w.addVillager(1, { job: "librarian" }); } while (!v.book || v.offers.some(o => o.pay === "paper"));
  await p.call("PUT", "/librarian-reroll/settings", { price: "any" }); await p.call("POST", "/librarian-reroll/halls", { bot: 1 }); await p.call("POST", "/librarian-reroll/bots/1/start", {});
  await until(async () => spotAt(await hall(), 1)?.state === "locked", 60000, "the lock"); assert.ok(seller.offers[0].uses >= 9, "paper was sold"); assert.deepEqual(w.log.trades.at(-1).gives, "bookshelf"); assert.equal(w.log.swaps, 0);
});

test("three bots share a hall without getting the same book twice", LIMIT, async t => {
  const list = ["mending", "silk_touch", "infinity", "flame", "channeling", "multishot", "aqua_affinity", "blindness"];
  const { w, p } = await start(t, { villagers: [0, 1, 2, 3, 4, 5, 6, 7], bots: 3, items: [["lectern", 4], ["paper", 64], ["paper", 64], ["emerald", 64], ["iron_axe", 1]], world: { cells: 8, enchants: list, sold: list }, plugin: { settings: { price: "any", level: "any" } } });
  await until(finished(p), 105000, "all to finish"); assert.deepEqual(books(w).sort(), [...list].sort()); assert.equal(w.log.trades.length, 8); assert.equal(w.log.brokeTraded, 0);
});

test("goes on after a restart where it was, with every lectern in place", LIMIT, async t => {
  const w = await createHallWorld({ enchants: ["mending", "silk_touch"], sold: ["mending", "silk_touch"], delay: [300, 300] }); for (const i of [0, 1]) w.addVillager(i); const db = new (require("better-sqlite3"))(":memory:");
  const items = [["lectern", 3], ["paper", 64], ["emerald", 64], ["iron_axe", 1]]; let p = loadPlugin({ db, settings: { price: "any" } }); t.after(async () => { await p.close(); w.close(); });
  const bot = await w.join("Tester", new Vec3(2.5, Y, 0.5), items); p.join(bot); w.introduce(bot); await p.call("POST", "/librarian-reroll/halls", { bot: 1 }); await p.call("POST", "/librarian-reroll/bots/1/start", {});
  const total = () => w.count("Tester", "lectern") + [0, 1].filter(i => w.isLectern(cellAt(i).lectern)).length + w.drops.size;
  // Shut down in the middle of swaps, five times; each time the lectern it had just taken goes back.
  for (let k = 0; k < 5; k++) {
    const n = w.log.swaps; await until(() => w.log.swaps > n || w.villagers.every(v => v.xp), 30000, "a swap"); await p.close();
    await new Promise(r => setTimeout(r, 200)); assert.ok(w.villagers.every(v => w.isLectern(cellAt(w.villagers.indexOf(v)).lectern) || !v.rolled), `lecterns after stop ${k}`); assert.equal(total(), 3);
    p = loadPlugin({ db, settings: { price: "any" } }); p.join(bot);
  }
  await until(finished(p), 60000, "the end"); assert.deepEqual(books(w).sort(), ["mending", "silk_touch"]); assert.equal(w.log.trades.length, 2);
});

test("a lock that wasn't written down before the program stopped is seen after the start, without paper or emeralds", LIMIT, async t => {
  const db = new (require("better-sqlite3"))(":memory:"), { w, p, bot, hall } = await start(t, { villagers: [0], items: [["lectern", 2], ["stone_axe", 1]], plugin: { ...ANY, db }, world: { enchants: ["mending"], sold: ["mending"] } });
  await until(async () => /waits for/.test(spotAt(await hall(), 0)?.why), 60000, "a book, held"); const swaps = w.log.swaps; await p.close();
  w.villagers[0].xp = 2; const q = loadPlugin({ db, ...ANY }); t.after(() => q.close()); q.join(bot);
  await until(async () => (await q.view()).bots.every(b => b.hall === null), 20000, "the end"); const s = (await q.view()).halls[0].spots[0];
  assert.equal(s.state, "locked"); assert.equal(s.book, "Mending"); assert.equal(w.log.trades.length, 0); assert.equal(w.log.swaps, swaps);
});

test("picks up villagers that are brought later, and closes the trapdoor behind them", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0], world: { ...ONE, hall: { trapdoor: "open" } }, plugin: ANY });
  await until(async () => spotAt(await hall(), 0)?.state === "locked", 60000, "the first"); assert.match((await p.view()).bots[0].work.detail, /3 books still missing/);
  const l = cellAt(0).lectern; assert.equal(w.at(l.x, l.y + 1, l.z).props.open, "false", "the trapdoor is closed"); assert.equal(spotAt(await hall(), 0).open, false);
  const late = w.addVillager(3); await until(() => late.xp > 0, 60000, "the late one");
  // The first one dies: its book is missing again, and the next villager there gets a book.
  w.remove(w.villagers[0]); await until(async () => spotAt(await hall(), 0)?.state === "empty", 45000, "the spot to be free"); assert.equal((await hall()).found, 1);
});

test("a villager that walks out stops the rerolling at spots with a way out", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1], world: { enchants: ["unbreaking"], sold: ["unbreaking"], rolls: Array.from({ length: 60 }, () => ({ ench: "unbreaking", level: 1, price: 9 })), hall: { trapdoor: null, slab: false } }, plugin: ANY, go: false });
  for (const i of [0, 1]) { const l = cellAt(i).lectern; w.set(l.x, l.y, l.z, "lectern", { facing: "south" }); }
  await p.call("POST", "/librarian-reroll/halls", { bot: 1 }); let h = await hall(); assert.ok(h.spots.length === 2 && h.spots.every(s => s.open), "both have a way out"); for (const v of w.villagers) v.walks = true;
  await p.call("POST", "/librarian-reroll/bots/1/start", {}); await until(async () => (await hall()).escaped, 60000, "one to escape");
  const n = w.log.swaps; await new Promise(r => setTimeout(r, 4000)); assert.equal(w.log.swaps, n, "the other one is left alone"); assert.ok(p.lines.some(l => /walked out/.test(l.text)));
});

test("says what is wrong with nitwits, and waits for babies to grow", LIMIT, async t => {
  const { w, hall } = await start(t, { villagers: [[0, { job: "nitwit" }], [1, { baby: true }], 2], world: { ...ONE, enchants: ["mending"], sold: ["mending"] }, plugin: ANY });
  await until(async () => spotAt(await hall(), 0)?.state === "stuck", 40000, "the nitwit"); assert.match(spotAt(await hall(), 0).why, /nitwit/); assert.ok(!w.isLectern(cellAt(1).lectern));
});

test("works with villagers that a server plugin shows as players", LIMIT, async t => {
  const { w, p } = await start(t, { villagers: [0, 1], world: { ...ONE, enchants: ["mending", "silk_touch"], sold: ["mending", "silk_touch"], realistic: true }, plugin: ANY });
  await until(finished(p), 100000, "both"); assert.deepEqual(books(w).sort(), ["mending", "silk_touch"]); assert.equal(w.log.brokeTraded, 0);
});

test("villagers shown as players take no job while somebody clicks them: they get the time, nobody is annoyed, and nitwits and babies are told apart", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, [1, { job: "nitwit" }], [2, { baby: true }], 3], world: { ...ONE, enchants: ["mending"], sold: ["mending"], realistic: true, busy: 2500 }, plugin: ANY });
  await until(async () => /nitwit/.test(spotAt(await hall(), 1)?.why || "") && /baby/.test(spotAt(await hall(), 2)?.why || ""), 60000, "the nitwit and the baby");
  await until(async () => books(w).length > 0, 60000, "the book, locked"); assert.equal(w.log.annoyed || 0, 0); assert.equal(w.log.brokeTraded, 0); assert.ok(!p.lines.some(l => /doesn't take/.test(l.text)));
});

test("a villager that still sits in the cart it came in is left alone until the cart is gone", LIMIT, async t => {
  const { p, bot, hall } = await start(t, { villagers: [0], world: { ...ONE, enchants: ["mending"], sold: ["mending"] }, plugin: ANY, go: false }), c = cellAt(0).villager;
  bot.entities[99999] = { id: 99999, name: "minecart", position: new Vec3(c.x + 0.5, c.y, c.z + 0.5) };
  await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 }); await p.call("POST", "/librarian-reroll/bots/1/start", {}); await new Promise(r => setTimeout(r, 4000)); assert.equal(spotAt(await hall(), 0).state, "empty");
  delete bot.entities[99999]; await until(async () => spotAt(await hall(), 0).state !== "empty", 20000, "it goes on once the cart is gone");
});
test("uses the hall Base building made, and its chest", LIMIT, async t => {
  const spots = [0, 1, 2, 3].map(i => ({ id: `s${i}`, build: 7, dimension: "minecraft:overworld", ...cellAt(i), supplies: [{ x: 1, y: 65, z: -1 }] })), shared = { building: { villagerSpots: () => spots } };
  const { w, p, hall } = await start(t, { villagers: [], items: [], go: false, world: { enchants: ["mending", "silk_touch"], sold: ["mending", "silk_touch"], chests: { [SUPPLY]: { items: [["lectern", 6], ["paper", 64], ["paper", 64], ["emerald", 40], ["stone_axe", 1]] } } }, plugin: { ...ANY, shared } });
  assert.equal(p.shared.librarianReroll.start(1, { build: 7 }), null); await until(async () => (await hall()).spots.length === 4, 10000, "the spots"); assert.equal(p.shared.librarianReroll.halls()[0].build, 7);
  const hold = p.shared.jobs["librarian-reroll"], keeper = () => p.shared.librarianReroll.keeper(7); assert.equal(keeper(), 1); await hold.pause(1); assert.equal(keeper(), 1, "still its hall while Base kit has the bot"); hold.resume(1);
  w.addVillager(0); w.addVillager(3); await until(finished(p), 90000, "both"); assert.deepEqual(books(w).sort(), ["mending", "silk_touch"]); assert.equal(keeper(), null);
  // What Base kit asks: which books are on sale.
  const api = p.shared.librarianReroll, st = api.stand(7); assert.deepEqual(st.books.map(b => b.level).sort(), [1, 1]); assert.equal(new Set(st.books.map(b => b.key)).size, 2); assert.deepEqual([st.villagers, st.farmers], [2, 0]); assert.equal(api.stand(8), null);
});

test("a hall from Base building gets a bot by itself once villagers are in it, and paper is made from sugar cane", LIMIT, async t => {
  const spots = [0, 1].map(i => ({ id: `s${i}`, build: 7, dimension: null, ...cellAt(i), supplies: [{ x: 1, y: 65, z: -1 }] })), made = [], crew = [1, 2];
  // What Base building says and does: two builders, and paper by hand (here it just swaps the items).
  let w; const handmade = { raw: (reg, wanted, bag) => { const n = k => bag.filter(b => b.name === k).reduce((a, b) => a + b.count, 0), left = wanted[0].count - n(wanted[0].item); return wanted[0].item !== "paper" ? [{ item: "leather", count: 1, cannot: true }] : n("sugar_cane") >= left ? [] : [{ item: "sugar_cane", count: left - n("sugar_cane") }]; }, make: async (bot, item, count) => { made.push([item, count]); w.give(bot.username, item, count); await new Promise(r => setTimeout(r, 300)); return count; } };
  const shared = { building: { villagerSpots: () => spots, handmade, crew: () => ({ bots: crew }), release: id => { crew.splice(crew.indexOf(id), 1); return true; } }, jobs: { building: { label: "Base building", has: id => crew.includes(id) } } };
  const r = await start(t, { villagers: [], items: [], bots: 2, go: false, world: { enchants: ["mending"], sold: ["mending"], chests: { [SUPPLY]: { items: [["lectern", 6], ["sugar_cane", 64], ["sugar_cane", 64], ["stone_axe", 1]] } } }, plugin: { ...ANY, shared } }); w = r.w;
  await new Promise(done => setTimeout(done, 2500)); assert.ok((await r.p.view()).bots.every(b => b.hall === null), "nobody starts in an empty hall");
  do { while (w.villagers.length) w.remove(w.villagers[0]); w.set(...Object.values(cellAt(0).lectern), "lectern", { facing: "south" }); w.addVillager(0, { job: "librarian" }); } while (!w.villagers[0].book || !w.villagers[0].offers.some(o => o.pay === "paper"));
  await until(() => crew.length === 1, 10000, "a builder to be taken"); await until(() => w.villagers[0].xp > 0, 60000, "the lock"); assert.equal(made[0][0], "paper"); assert.equal(w.log.trades[0].pay, "paper");
  await until(async () => (await r.p.view()).bots.every(b => b.hall === null), 10000, "the end"); assert.equal((await r.hall()).found, 1);
});

// A base on its own: five villagers, one lectern, crops in a farm's own chest and in the hall's.
test("three farmers buy the crops, one lectern does for all librarians, and one bot stays to go on selling", LIMIT, async t => {
  const spots = [0, 1, 2, 3, 4].map(i => ({ id: `s${i}`, build: 7, dimension: "overworld", ...cellAt(i), supplies: [{ x: 1, y: 65, z: -1 }] })), FARM = "1,65,1";
  const shared = { building: { villagerSpots: () => spots, crew: () => ({ bots: [1], alone: true }), rooms: () => [{ type: "pumpkin", done: true, chests: [{ x: 1, y: 65, z: 1 }] }, { type: "pumpkin", done: false, chests: [{ x: 50, y: 65, z: 1 }] }] } };
  const items = [["lectern", 1], ["composter", 3], ["cobblestone", 16], ["potato", 64], ["potato", 64], ["potato", 64], ["carrot", 64], ["carrot", 64], ["paper", 64], ["paper", 64], ["stone_axe", 1], ["stone_pickaxe", 1]];
  const { w, p, hall } = await start(t, { villagers: [0, 1, 2, 3, 4], items: [["iron_axe", 1], ["iron_pickaxe", 1]], go: false, plugin: { ...ANY, shared },
    world: { enchants: ["mending", "silk_touch"], sold: ["mending", "silk_touch"], cells: 6, reach: true, crops: [["wheat", "beetroot"], ["potato", "carrot"], ["potato", "carrot"], ["carrot", "potato"], ["carrot", "potato"]], chests: { [SUPPLY]: { items }, [FARM]: { items: [["pumpkin", 64], ["pumpkin", 64]] } } } });
  assert.deepEqual(p.shared.librarianReroll.sells(7), ["potato", "carrot", "pumpkin"]); assert.equal(p.shared.librarianReroll.start(1, { build: 7 }), null);
  await until(async () => { const h = await hall(); return h?.found === 2 && h.spots.every(s => s.state === "locked"); }, 100000, "every villager to be locked"); const h = await hall();
  assert.equal(h.farmers, 3); assert.deepEqual(books(w).filter(Boolean).sort(), ["mending", "silk_touch"]); assert.ok(w.villagers.filter(v => v.job === "farmer").every(v => v.xp)); assert.equal(w.log.reserved || 0, 0, "nobody reserved another one's block");
  assert.ok(h.sold.potato > 0 && h.sold.carrot > 0 && h.sold.pumpkin > 0, JSON.stringify(h.sold)); assert.equal((await p.view()).bots[0].hall, "build-7", "one bot stays for the crops");
  assert.ok(w.log.trades.filter(x => ["potato", "carrot", "pumpkin"].includes(x.pay)).length >= 3);
});
test("a full bag: single emeralds go together, useless things into storage, and the farmers get their crops", LIMIT, async t => {
  const DROP = "1,65,1", box = { id: 2, x: 1, y: 65, z: 1 }, base = { id: 1, x: 1, y: 65, z: -1 }, Database = require("better-sqlite3"), own = new Database(":memory:"); let w = null; const slots = k => w.chests[k].slots.filter(Boolean);
  own.exec("CREATE TABLE chests(id INTEGER,x,y,z,enabled,role); CREATE TABLE chest_contents(chest_id,slot,item_name,item_json,count); INSERT INTO chests VALUES(1,1,65,-1,1,'storage'),(2,1,65,1,1,'dropoff')");
  const api = { reportContents() {}, sources: n => { const c = slots(SUPPLY).filter(i => i.name === n).reduce((a, i) => a + i.count, 0); return c ? [{ chest: base, count: c }] : []; } };
  const spots = [0].map(i => ({ id: `s${i}`, build: 7, dimension: "overworld", ...cellAt(i), supplies: [] })), shared = { building: { villagerSpots: () => spots, crew: () => ({ bots: [1], alone: true }), rooms: () => [] },
    storages: { of: () => api, db: () => own, idOf: () => 1, idOfBot: () => 1, shared: () => ({ storage: api }), dumpOf: () => ({ putChests: () => [box], accepts: () => true, dumpName: () => "dumpchest" }) } };
  const r = await start(t, { villagers: [0], items: [["iron_axe", 1], ["iron_pickaxe", 1], ["composter", 1], ["potato", 36]], go: false, plugin: { shared, settings: { price: "any", farmers: 1 } },
    world: { cells: 2, crops: Array(20).fill(["potato", "carrot"]), chests: { [SUPPLY]: { items: [...Array(12).fill(["potato", 64]), ...Array(8).fill(["carrot", 64])] }, [DROP]: { items: [] } } } }); w = r.w;
  const me = w.players.get("Tester1"), Item = require("prismarine-item")(w.registry), empty = () => { const l = []; for (let s = 9; s < 45; s++) if (!me.slots[s]) l.push(s); return l; };
  for (const s of empty().slice(0, 8)) me.slots[s] = new Item(w.registry.itemsByName.emerald.id, 1); for (const s of empty().slice(0, -1)) me.slots[s] = new Item(w.registry.itemsByName.poisonous_potato.id, 64);
  r.bot._client.write("close_window", { windowId: 0 }); await until(() => r.bot.inventory.items().filter(i => i.name === "emerald").length === 8, 5000, "the full bag");
  assert.equal(r.p.shared.librarianReroll.start(1, { build: 7 }), null); await until(async () => { const s = (await r.hall())?.sold || {}; return s.potato >= 14 && s.carrot >= 14; }, 90000, "the crops to be sold");
  assert.ok(me.slots.filter(i => i?.name === "emerald").length <= 2, "emeralds lie together"); assert.ok(slots(DROP).some(i => i.name === "poisonous_potato")); assert.ok(r.p.logs.some(l => /put .*poisonous potato.* into storage/.test(l.text)));
  const f = (await r.hall()).spots.find(s => s.farmer); const two = f.sells.filter(o => ["potato", "carrot"].includes(o.crop)); assert.equal(two.length, 2); assert.ok(two.every(o => o.price > 0 && o.left <= 2), JSON.stringify(f.sells));
});
test("two bots, and villagers that take long to show a job: still only one cell is open at a time, so nobody reserves another one's block", LIMIT, async t => {
  const { w, hall } = await start(t, { villagers: [0, 1, 2, 3], bots: 2, items: [["lectern", 4], ["cobblestone", 16], ["paper", 64], ["paper", 64], ["emerald", 64], ["iron_axe", 1], ["iron_pickaxe", 1]], world: { ...ONE, realistic: true, reach: true, busy: 1500, delay: [2500, 500], news: false }, plugin: { ...ANY, waits: { gate: 1500, quiet: [1000, 2000, 3000, 4000, 5000] } } });
  await until(async () => w.log.reserved || (await hall())?.found >= 3, 100000, "three books"); assert.equal(w.log.reserved || 0, 0); assert.ok((await hall()).spots.every(s => !/doesn't take/.test(s.why || "")));
});
test("a villager that doesn't answer is asked again later, the page says what the server says, and an old figure in its cell doesn't get in the way", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, [1, { at: new Vec3(cellAt(1).villager.x + 0.8, cellAt(1).villager.y, cellAt(1).villager.z + 0.5) }]], go: false, world: { enchants: ["mending", "silk_touch"], sold: ["mending", "silk_touch"], realistic: true, rolls: Array.from({ length: 40 }, (_, i) => ({ ench: i % 2 ? "mending" : "silk_touch", level: 1, price: 10 })) }, plugin: { ...ANY, waits: { refused: [3000, 3000], quiet: [600, 1000, 2000, 3000] } } });
  for (const v of w.villagers) { w.set(...Object.values(cellAt(w.villagers.indexOf(v)).lectern), "lectern", { facing: "south" }); } await until(() => w.villagers.every(v => v.offers), 5000, "two librarians");
  Object.assign(w.villagers[0], { deaf: 5, says: "Bob is fighting" });
  // The two books take turns: with waits this short a long row of the same one annoys a villager by itself.
  // A figure the server forgot to take away stands in the second cell, right in its middle, and never answers.
  const ghost = w.addVillager(1, { job: "nitwit" }); ghost.deaf = 1e6;
  assert.equal((await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 })).status, 200); assert.equal((await p.call("POST", "/librarian-reroll/bots/1/start", {})).status, 200);
  await until(async () => /server says: Bob is fighting/.test(spotAt(await hall(), 0)?.why || ""), 30000, "the reason"); await until(async () => [0, 1].every(((h) => i => spotAt(h, i)?.state === "locked")(await hall())), 90000, "both to be locked");
  assert.ok(ghost.deaf < 1e6, "the old figure was tried first"); assert.equal(p.logs.filter(l => /server says/.test(l.text)).length, 1); assert.equal(w.log.annoyed || 0, 0);
});
// How many job blocks stand in front of villagers without a job, at worst and for longer than a moment.
const openAt = w => { let worst = 0; const free = () => w.villagers.filter((v, i) => v.job === "none" && w.at(...Object.values(cellAt(i).lectern)).name === "lectern").length; let last = 0; const t = setInterval(() => { const n = free(); worst = Math.max(worst, Math.min(n, last)); last = n; }, 100); return { stop: () => clearInterval(t), get worst() { return worst; } }; };
test("villagers that are given up get their lectern taken back, whatever they answer, so nobody reserves another one's", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1, 2, 3], items: KIT4, world: { ...ONE, rolls: Array.from({ length: 5 }, () => ({ ench: "mending", level: 1, price: 10 })), realistic: true, reach: true, busy: 300 }, plugin: { ...ANY, waits: { refused: [3000], busy: 2000, quiet: [400, 600, 800], job: 3000, take: [3000], shunned: [5000], rest: [5000] } } });
  // Each of them falls silent for a while once it has lost its first job.
  const seen = new Set(), mute = setInterval(() => { for (const v of w.villagers) if (v.rolled && v.job === "none" && !seen.has(v)) { seen.add(v); v.deaf = 1e6; setTimeout(() => { v.deaf = 0; }, 20000); v.says = seen.size % 2 ? "This villager is trading with another player." : "Hm."; v.wait = Date.now() + 22000; } }, 20), open = openAt(w); t.after(() => { clearInterval(mute); open.stop(); });
  await until(async () => (await hall())?.found >= 2 && seen.size > 1, 105000, "two books"); assert.ok(seen.size > 1, "some fell silent"); assert.ok(open.worst <= 1, `${open.worst} lecterns stood free at once`); assert.equal(w.log.reserved || 0, 0);
  assert.ok(p.logs.some(l => /server says: /.test(l.text)));
});
test("a villager that takes no job holds up the others for seconds only, and is tried less and less often", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1, 2, 3], items: KIT4, go: false, world: { ...ONE, sold: ["mending", "silk_touch"], realistic: true, reach: true, rolls: [["mending", 1], ["infinity", 1], ["infinity", 1], ["infinity", 1], ["silk_touch", 1]].map(([ench, level]) => ({ ench, level, price: 10 })) }, plugin: { ...ANY, waits: { take: [2500], shunned: [6000, 60000] } } });
  // The first one shows how it is done, the next two never take a job.
  w.villagers[1].wait = w.villagers[2].wait = Infinity; const stood = [0, 0, 0, 0]; const timer = setInterval(() => w.villagers.forEach((v, i) => { if (v.job === "none" && w.at(...Object.values(cellAt(i).lectern)).name === "lectern") stood[i] += 100; }), 100); t.after(() => clearInterval(timer));
  assert.equal((await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 })).status, 200); assert.equal((await p.call("POST", "/librarian-reroll/bots/1/start", {})).status, 200);
  await until(async () => (await hall())?.found >= 2, 60000, "the books of the two that work"); const h = await hall(); assert.ok([0, 3].every(i => spotAt(h, i).book), "both that work have one");
  await until(async () => [1, 2].every(((h) => i => /doesn't take the lectern/.test(spotAt(h, i)?.why || ""))(await hall())), 30000, "said on the page"); await new Promise(r => setTimeout(r, 12000));
  assert.ok(stood[1] + stood[2] < 26000, `their lecterns stood for ${stood.join("/")} ms`); assert.equal(w.log.annoyed || 0, 0); assert.equal(w.log.reserved || 0, 0);
});
test("villagers that take no lectern right after they lost one each get the break they need, and the bot does the others meanwhile", LIMIT, async t => {
  const roll = ench => ({ ench, level: 1, price: 10 }), { w, p, hall } = await start(t, { villagers: [0, 1], items: KIT4, go: false, world: { ...ONE, sold: ["mending", "silk_touch", "flame"], realistic: true, reach: true, busy: 300, rolls: [...Array(18).fill(roll("infinity")), roll("mending"), roll("silk_touch"), roll("flame")] }, plugin: { settings: { price: "any", books: { infinity: { skip: true } } }, waits: { take: [2500], rest: [6000, 15000], shunned: [60000] } } });
  const [a, b] = w.villagers; a.rest = 4000; b.rest = 9000; b.says = "[+] Newcomer"; const open = openAt(w), seen = new Set(), timer = setInterval(async () => { for (const s of (await hall())?.spots || []) if (s.why) seen.add(s.why); }, 200); t.after(() => { clearInterval(timer); open.stop(); });
  assert.equal((await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 })).status, 200); assert.equal((await p.call("POST", "/librarian-reroll/bots/1/start", {})).status, 200);
  await until(() => a.rolled >= 4 && b.rolled >= 3, 90000, "tries of both"); const h = p.plugin._halls((await hall()).id), of = i => h.spots.get(Object.values(cellAt(i).villager).join(","));
  assert.ok(of(0).rest > 1500 && of(0).rest <= 6000, `${of(0).rest} ms`); assert.ok(of(1).rest > 9000 - 1 && of(1).rest <= 15000, `${of(1).rest} ms`);
  assert.ok(a.shunned <= 2, `too soon ${a.shunned} times`); assert.ok(b.shunned <= 2, `too soon ${b.shunned} times`); assert.ok(open.worst <= 1); assert.equal(w.log.reserved || 0, 0); assert.equal(w.log.annoyed || 0, 0);
  assert.ok([...seen].some(x => /^rests \d+ seconds/.test(x))); assert.ok(![...seen].some(x => /nitwit/.test(x)), [...seen].join("; "));
});
test("what the server says about somebody coming or going is no reason, and no names are shown", LIMIT, async t => {
  const { w, hall } = await start(t, { villagers: [0], items: KIT4, world: { ...ONE, realistic: true }, plugin: { ...ANY, waits: { refused: [2000] } } }); const v = w.villagers[0]; v.job = "librarian"; v.lectern = fronts(0); w.set(...Object.values(fronts(0)), "lectern", { facing: "south" });
  const why = async () => (await hall())?.spots[0]?.why || ""; Object.assign(v, { deaf: 1e6, says: "[+] Newcomer" }); await until(async () => /doesn't open/.test(await why()), 30000, "no answer"); assert.equal(await why(), "it doesn't open its trades");
  v.says = "I am busy with Tester1."; await until(async () => /server says/.test(await why()), 40000, "the reason"); assert.match(await why(), /I am busy with somebody\./);
});
// Cells 0 and 2 are two blocks apart, as in the live hall. A villager there was traded with by somebody else.
const NEXT = { villagers: [[0, { job: "librarian", xp: 5 }], 2], items: KIT4, go: false, world: { enchants: ["mending", "silk_touch", "flame"], sold: ["mending", "silk_touch", "flame"], realistic: true, gap: 1200 }, plugin: ANY };
test("while a villager's figure is away for a moment, the trades of the one next door don't count for it", LIMIT, async t => {
  const { w, p, hall } = await start(t, NEXT); Object.assign(w.villagers[0], { wait: Infinity }); w.set(...Object.values(cellAt(0).lectern), "lectern", { facing: "south" });
  assert.equal((await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 })).status, 200); assert.equal((await p.call("POST", "/librarian-reroll/bots/1/start", {})).status, 200);
  await until(async () => { const s = spotAt(await hall(), 2); assert.notEqual(s?.state === "locked" && !w.villagers[1].xp, true, "done by the neighbour's trades"); return s?.state === "locked"; }, 90000, "the second one"); assert.equal(w.log.trades.length, 1); assert.equal(w.log.trades[0].villager, w.villagers[1]);
});
test("a spot that was done by the trades of the one next door opens again by itself", LIMIT, async t => {
  const { w, p, hall } = await start(t, NEXT); w.set(...Object.values(cellAt(0).lectern), "lectern", { facing: "south" });
  assert.equal((await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 })).status, 200); const h = p.plugin._halls((await hall()).id), [a, b] = [0, 2].map(i => h.spots.get(Object.values(cellAt(i).villager).join(",")));
  const offers = [{ index: 0, pay: "paper", price: 24, gives: "emerald", count: 1, left: 16, used: 0 }]; Object.assign(a, { state: "locked", offers, lockedAt: 1 }); Object.assign(b, { state: "locked", offers: [{ ...offers[0], left: 13, used: 3 }] });
  assert.equal((await p.call("POST", "/librarian-reroll/bots/1/start", {})).status, 200); await until(() => w.villagers[1].xp, 90000, "the second one"); assert.equal(spotAt(await hall(), 0).state, "locked"); assert.equal(w.log.trades.length, 1);
});
test("a locked librarian keeps its book, price and tries when its figure comes late after a restart, or is gone for a while", LIMIT, async t => {
  const w = await createHallWorld({ enchants: ["mending"], sold: ["mending"], realistic: true }); w.addVillager(0); const db = new (require("better-sqlite3"))(":memory:"); let p = loadPlugin({ db, settings: { price: "any" } }); t.after(async () => { await p.close(); w.close(); });
  const bot = await w.join("Tester1", new Vec3(2.5, Y, 0.5), KIT4), spot = async () => (await p.view()).halls[0].spots[0]; p.join(bot, 1); w.introduce(bot); await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 }); await p.call("POST", "/librarian-reroll/bots/1/start", {});
  await until(async () => (await spot())?.state === "locked", 60000, "the lock"); const had = await spot(); assert.ok(had.price > 0 && had.tries > 0); await p.close();
  // The program stopped while the figure was away, an hour ago.
  const row = db.prepare("SELECT hall,spot,data FROM librarian_reroll_spots").get(); db.prepare("UPDATE librarian_reroll_spots SET data=? WHERE spot=?").run(JSON.stringify({ ...JSON.parse(row.data), missingSince: Date.now() - 3600000, seenAt: Date.now() - 3600000 }), row.spot);
  p = loadPlugin({ db, settings: { price: "any" } }); const v = w.villagers[0]; w.remove(v); await new Promise(r => setTimeout(r, 300)); p.join(bot, 1); const h = p.plugin._halls(row.hall), s = h.spots.get(row.spot);
  h.scan(bot); assert.equal(s.state, "locked", "not taken for empty at once");
  // Gone for longer than half a minute: empty, but known again when it is back.
  s.missingSince = Date.now() - 31000; h.scan(bot); assert.equal(s.state, "empty"); w.addVillager(0, { job: "librarian", xp: v.xp, offers: v.offers });
  await p.call("POST", "/librarian-reroll/bots/1/start", {}); await until(async () => (await spot())?.state === "locked", 30000, "known again"); const now = await spot(); assert.deepEqual([now.book, now.price, now.tries], [had.book, had.price, had.tries]);
});
test("lecterns left in front of villagers without a job (as after a restart) are taken back first", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1, 2, 3], items: KIT4, go: false, world: { ...ONE, realistic: true, reach: true }, plugin: { ...ANY, waits: { quiet: [400, 600, 1000, 2000] } } });
  assert.equal((await p.call("POST", "/librarian-reroll/halls", { bot: 1, radius: 40 })).status, 200); const l = i => fronts(i); await until(async () => (await hall())?.spots.length === 4, 5000, "the hall");
  for (let i = 0; i < 4; i++) w.villagers[i].wants = new Vec3(...Object.values(l((i + 1) % 4))); for (let i = 0; i < 4; i++) w.set(...Object.values(l(i)), "lectern", { facing: "south" });
  const { spots } = await hall(), id = (await hall()).id; for (const s of spots) { const h = p.plugin._halls(id).spots.get(s.id); Object.assign(h, { state: "stuck", tries: 2, why: "it doesn't open its trades", retryAt: Date.now() + 90000 }); }
  assert.equal((await p.call("POST", "/librarian-reroll/bots/1/start", {})).status, 200); await until(() => w.villagers.filter((v, i) => v.job === "none" && w.at(...Object.values(l(i))).name === "lectern").length <= 1, 45000, "the lecterns to be taken back"); await until(async () => (await hall())?.found >= 1, 60000, "a book");
});
test("where a sign over a villager shows its job, the bot goes by that and clicks nobody that has none", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1, 2, 3], items: KIT4, world: { ...ONE, realistic: true, reach: true, signs: true, busy: 4000 }, plugin: ANY });
  await until(async () => (await hall())?.found >= 3, 100000, "three books"); assert.equal(w.log.reserved || 0, 0); const n = w.villagers.reduce((n, v) => n + v.rolled, 0), idle = w.log.idle || 0; assert.ok(idle <= 4, `${idle} clicks on villagers without a job in ${n} tries`);
});
test("signs that don't change are no reason to give up: then the menu tells", LIMIT, async t => {
  const { hall } = await start(t, { villagers: [0, 1], items: KIT4, world: { enchants: ["mending", "silk_touch"], sold: ["mending", "silk_touch"], realistic: true, signs: "stale" }, plugin: { ...ANY, waits: { job: 2500, quiet: [600, 1000, 2000] } } });
  await until(async () => (await hall())?.found === 2, 90000, "two books");
});
test("a recording tells what was clicked and answered, without places or names, and leaves the bot as it was", LIMIT, async t => {
  const { w, p, bot } = await start(t, { villagers: [0, 1], world: { ...ONE, realistic: true, signs: true }, plugin: ANY }), at = "/librarian-reroll/recording";
  assert.equal((await p.call("POST", at, { bot: 1, minutes: 11 })).status, 400); assert.equal((await p.call("POST", at, { bot: 1, minutes: 0.15 })).body.running, true); w.villagers[0].deaf = w.villagers[1].deaf = 1; w.villagers[0].says = w.villagers[1].says = "Tester1 can't do that at 12 -34 56";
  await until(async () => !(await p.call("GET", at)).body.running, 15000, "its end"); const { text } = (await p.call("GET", at)).body; assert.match(text, /OUT click on spot \d/); assert.match(text, /IN {2}window \d+ opens/); assert.match(text, /shows "Bob/); assert.doesNotMatch(text, /Tester1|-34|56 |can't do that/);
  assert.equal(Object.hasOwn(bot._client, "write"), false); assert.equal(Object.values(cellAt(0).villager).join(",").length > 0 && text.includes(Object.values(cellAt(0).villager).join(",")), false);
});
test("without plain blocks to put in front of them, villagers do reserve each other's block (what the plugs are for)", LIMIT, async t => {
  const { w } = await start(t, { villagers: [0, 1, 2, 3], go: false, world: { ...ONE, reach: true } });
  w.set(...Object.values(cellAt(2).lectern), "lectern", { facing: "south" }); await until(() => w.log.reserved || w.villagers[2].lectern, 5000, "somebody to take it"); assert.ok(w.villagers.some(v => v.wants || v.lectern));
});
test("the lectern of a locked librarian moves on, and comes back", LIMIT, async t => {
  const { w, p, hall } = await start(t, { villagers: [0, 1, 2], items: [["lectern", 1], ["cobblestone", 8], ["paper", 64], ["paper", 64], ["emerald", 40], ["iron_axe", 1], ["iron_pickaxe", 1]], world: { enchants: ["mending", "silk_touch", "flame"], sold: ["mending", "silk_touch", "flame"], reach: true }, plugin: ANY });
  await until(async () => (await hall())?.found === 3 && w.villagers.every(v => v.xp), 100000, "three books with one lectern"); assert.equal((await hall()).lent, 2); assert.deepEqual((await hall()).spots.map(s => s.plug).sort(), ["cobblestone", "cobblestone", null], "says which are blocked off"); assert.equal((await p.view()).bots[0].hall !== null, true, "not finished while librarians can't restock");
  w.give("Tester1", "lectern", 2); await until(finished(p), 60000, "the lecterns to be back"); await until(() => w.villagers.every(v => v.lectern), 3000, "each villager to work at its lectern again"); assert.equal((await hall()).lent, 0); assert.ok((await hall()).spots.every(s => !s.plug));
});
test("buys its first lectern in the shop only when that is allowed and nothing is there to make one from", LIMIT, async t => {
  const asked = []; let w; const shop = { look: async id => { asked.push(["look", id]); return { ok: true }; }, price: item => ({ sells: item === "lectern", buyEach: 400 }), buy: async (id, item, n, o) => { asked.push(["buy", id, item, n, o.maxCost, o.purpose]); w.give("Tester1", item, n); return { got: n, spent: 400 }; } };
  const r = await start(t, { villagers: [0, 1], items: [["paper", 64], ["emerald", 40], ["iron_axe", 1]], world: { enchants: ["mending"], sold: ["mending"] }, plugin: { ...ANY, shared: { shop } } }); w = r.w;
  await until(async () => /needs? a lectern/.test((await r.p.view()).bots[0].work?.detail || ""), 20000, "it to say what is missing"); assert.deepEqual(asked, []);
  await r.p.call("PUT", "/librarian-reroll/settings", { shop: true }); await until(() => w.villagers.some(v => v.xp), 60000, "a lock"); assert.deepEqual(asked.filter(a => a[0] === "buy"), [["buy", 1, "lectern", 1, 440.00000000000006, "librarian-reroll"]]);
});
test("never buys what it could make, also when making it fails", LIMIT, async t => {
  const asked = []; let made = 0; const shop = { look: async () => { asked.push("look"); return { ok: true }; }, price: () => ({ sells: true, buyEach: 1 }), buy: async () => { asked.push("buy"); return { got: 0 }; } };
  await start(t, { villagers: [0], items: [["emerald", 40], ["iron_axe", 1], ["oak_planks", 8], ["bookshelf", 1]], world: { enchants: ["mending"], sold: ["mending"] }, plugin: { settings: { price: "any", shop: true }, shared: { shop, building: { handmade: { raw: () => [], make: async () => { made++; throw new Error("the bag is full"); } } } } } });
  await until(() => made > 0, 30000, "a try to make one"); await new Promise(r => setTimeout(r, 4000)); assert.deepEqual(asked, []);
});
// A base on its own with everything locked: its storage is a supply chest and a Drop-Off, and the list of what is in there follows a little later.
// second: what the librarians sell beside their book.
// more: a fourth villager, which looks for a book that nobody has.
async function bookShop(t, second, more = false) {
  const Database = require("better-sqlite3"), DROP = "1,65,1", own = new Database(":memory:"), box = { id: 2, x: 1, y: 65, z: 1 }, base = { id: 1, x: 1, y: 65, z: -1 }, main = [];
  own.exec("CREATE TABLE chests(id INTEGER,x,y,z,enabled,role); CREATE TABLE chest_contents(chest_id,slot,item_name,item_json,count); INSERT INTO chests VALUES(1,1,65,-1,1,'storage'),(2,1,65,1,1,'dropoff')");
  let w = null; const slots = k => w.chests[k].slots.filter(Boolean), api = { reportContents() {}, sources: n => { const c = slots(SUPPLY).filter(i => i.name === n).reduce((a, i) => a + i.count, 0); return c ? [{ chest: base, count: c }] : []; } };
  const spots = [0, 1, 2, 3].map(i => ({ id: `s${i}`, build: 7, dimension: "overworld", ...cellAt(i), supplies: [] })), shared = { storage: { sources: n => { main.push(n); return []; } }, building: { villagerSpots: () => spots, crew: () => ({ bots: [1], alone: true }), rooms: () => [] },
    storages: { of: () => api, db: () => own, idOf: () => 1, idOfBot: () => 1, shared: () => ({ storage: api }), dumpOf: () => ({ putChests: () => [box], accepts: () => true, dumpName: () => "dumpchest" }) } };
  const r = await start(t, { villagers: more ? [0, 1, 2, 3] : [0, 1, 2], items: [["iron_axe", 1]], go: false, plugin: { shared, settings: { price: "any", farmers: 0, copies: 2, ...(more ? { books: { infinity: { level: 1 } } } : {}) } },
    world: { enchants: ["mending", "silk_touch", "flame", ...(more ? ["infinity"] : [])], sold: ["mending", "silk_touch", "flame"], cells: 4, second, chests: { [SUPPLY]: { items: [["lectern", 3], ["cobblestone", 8], ["paper", 64], ["paper", 64], ["emerald", 64], ["emerald", 64], ["emerald", 64], ["emerald", 64], ["emerald", 64], ["emerald", 64], ["emerald", 64]] }, [DROP]: { items: [] } } } }); w = r.w; const { p, hall } = r;
  const index = setInterval(() => { own.exec("DELETE FROM chest_contents"); slots(DROP).forEach((i, k) => own.prepare("INSERT INTO chest_contents VALUES(2,?,?,?,?)").run(k, i.name, JSON.stringify({ name: i.name, components: i.components }), i.count)); }, 3000); t.after(() => clearInterval(index));
  assert.equal(p.shared.librarianReroll.start(1, { build: 7 }), null); const there = () => slots(DROP).filter(i => i.name === "enchanted_book").length;
  await until(async () => (await hall())?.found === 3 && w.villagers.filter(v => v.xp).length === 3, 90000, "three books locked");
  return { w, p, hall, there, main, emeralds: () => slots(SUPPLY).concat(slots(DROP)).filter(i => i.name === "emerald").reduce((a, i) => a + i.count, 0) };
}
test("buys the finished books for the base's own storage, with books out of bookshelves, and stops at the wanted number", LIMIT, async t => {
  const { w, p, hall, there, main } = await bookShop(t, "shelf");
  // The next round is ten minutes away: it is due now.
  const turn = async n => { await until(() => { p.plugin._due?.(); return there() >= n; }, 60000, `${n} books in storage`); };
  await turn(6); await new Promise(r => setTimeout(r, 4000)); p.plugin._due(); await new Promise(r => setTimeout(r, 4000)); assert.equal(there(), 6, "two of each, and no more"); assert.deepEqual(main, [], "nothing from the main storage");
  assert.ok(w.log.trades.some(x => x.gives === "bookshelf"), "bookshelves for the books"); assert.equal(p.shared.librarianReroll.stand(7)?.shelves, true, "others can see that bookshelves are sold"); assert.ok(w.villagers.every(v => v.lectern), "every lectern stands"); const h = await hall(); assert.deepEqual(h.spots.filter(s => s.state === "locked").map(s => s.have), [2, 2, 2]); assert.equal((await p.view()).bots[0].hall, "build-7", "it stays to buy more later");
});
test("while a librarian still waits for its book, one copy of each finished one is enough", LIMIT, async t => {
  const { w, p, there } = await bookShop(t, "shelf", true); await until(() => { p.plugin._due(); return there() >= 3; }, 90000, "one of each");
  const n = w.log.trades.length; for (let i = 0; i < 6; i++) { p.plugin._due(); await new Promise(r => setTimeout(r, 2000)); } assert.equal(there(), 3); assert.ok(w.villagers.some(v => !v.xp), "one still looks"); assert.equal(w.log.trades.slice(n).filter(x => x.gives === "enchanted_book").length, 0);
});
test("without plain books to trade with, the emeralds stay in storage", LIMIT, async t => {
  const { w, p, there, emeralds } = await bookShop(t, "paper"), none = () => p.logs.filter(l => /no plain books/.test(l.text)).length; await until(() => { p.plugin._due(); return none(); }, 30000, "a round without books");
  await new Promise(r => setTimeout(r, 3000)); const n = emeralds(), opened = w.log.chests; for (let i = 0; i < 4; i++) { p.plugin._due(); await new Promise(r => setTimeout(r, 1500)); }
  assert.equal(emeralds(), n); assert.equal(there(), 0); assert.equal(none(), 1, "said once"); assert.equal(w.log.chests, opened, "no chest opened for nothing");
});
