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
  const { w, p, hall } = await start(t, { villagers: [1], world: w0, plugin: ANY, go: false });
  // One sells Mending already; one is only good for paper; both have their lectern and were traded with.
  for (const i of [0, 2]) { const l = cellAt(i).lectern; w.set(l.x, l.y, l.z, "lectern", { facing: "south" }); }
  const mend = w.addVillager(0, { job: "librarian", xp: 2 }), paper = w.addVillager(2, { job: "librarian", xp: 12, level: 2 }), index = w.list.findIndex(e => e.id === "mending");
  mend.offers = [{ pay: "emerald", price: 20, gives: "enchanted_book", also: "book", uses: 1, max: 12, rawOut: { present: true, itemCount: 1, itemId: w.registry.itemsByName.enchanted_book.id, addedComponentCount: 1, removedComponentCount: 0, components: [{ type: "stored_enchantments", data: { enchantments: [{ id: index, level: 1 }] } }], removeComponents: [] } }];
  paper.offers = [{ pay: "paper", price: 24, gives: "emerald", uses: 3, max: 16 }]; const kept = [JSON.stringify(mend.offers), JSON.stringify(paper.offers)];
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

test("uses the hall Base building made, and its chest", LIMIT, async t => {
  const spots = [0, 1, 2, 3].map(i => ({ id: `s${i}`, build: 7, dimension: "minecraft:overworld", ...cellAt(i), supplies: [{ x: 1, y: 65, z: -1 }] })), shared = { building: { villagerSpots: () => spots } };
  const { w, p, hall } = await start(t, { villagers: [], items: [], go: false, world: { enchants: ["mending", "silk_touch"], sold: ["mending", "silk_touch"], chests: { [SUPPLY]: { items: [["lectern", 6], ["paper", 64], ["paper", 64], ["emerald", 40], ["stone_axe", 1]] } } }, plugin: { ...ANY, shared } });
  assert.equal(p.shared.librarianReroll.start(1, { build: 7 }), null); await until(async () => (await hall()).spots.length === 4, 10000, "the spots"); assert.equal(p.shared.librarianReroll.halls()[0].build, 7);
  w.addVillager(0); w.addVillager(3); await until(finished(p), 90000, "both"); assert.deepEqual(books(w).sort(), ["mending", "silk_touch"]);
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
