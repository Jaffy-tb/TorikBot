// 1.1.42: the books kits report as missing (kits_needs, and kits_books for older librarians).
const test = require("node:test");
const assert = require("node:assert");
const { createRunner, newTeam } = require("../src/runner");
const lib = require("../src/core-lib");
const { book, ench, memDb, mkStore, fakeBot, goals, sharedFor } = require("./fake-bot");
const get = (db, k) => JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "null");
const piece = (name, item, ...enchants) => ({ name, item, enchants: enchants.map(([name, level]) => ({ name, level })) });

function setup(t, { items = [], presets, orders = 1, stored = [], make } = {}) {
  const clock = { t: 1e12 }, bot = fakeBot({ items }), db = memDb(), s = mkStore(db), made = [];
  db.prepare("INSERT INTO settings VALUES('librarian_config',?)").run(JSON.stringify({ wanted: [{ name: "Protection" }, { name: "Overload" }] }));
  const gear = presets.map(p => s.saveGear(p)), kit = s.saveKit({ name: "Kit", gear: gear.map(g => ({ gearId: g.id })) });
  for (let i = 0; i < orders; i++) s.addOrder({ type: "kit", ref: kit.id });
  const sh = sharedFor(bot, { anvil: { config: () => ({ anvil: { x: 5, y: 64, z: 0 } }), makeOn: (b, id, o) => {
    made.push({ name: o.name, count: o.count, record: o.record });
    const rec = { ...(o.record || { id: "job", name: o.name, level: o.level, count: o.count, made: 0 }), status: "waiting", message: `not enough ${o.name} books yet: 1 more ${o.name} ${lib("trade").books.ROMAN[o.level]} needed (the librarian job buys more); looking again in 10 min` };
    o.save(rec); return { promise: Promise.resolve(make?.(o) || rec), stop() {} }; } }, storage: {} });
  const CH = lib("trade").chests, real = { ...CH }; t.after(() => Object.assign(CH, real));
  let reads = 0;
  CH.indexRows = (_, n) => { if (n !== "enchanted_book") reads++; return [...(/^diamond_/.test(n) ? [{ name: n, count: 99, components: [] }] : []), ...stored.filter(x => x.name === n)].map((item, i) => ({ chest: { id: 1 }, slot: i, count: item.count || 1, item })); };
  const team = newTeam(), r = createRunner({ bot, id: 1, store: s, goals, walk: async () => {}, shared: () => sh, napScale: 0.001, now: () => clock.t, team });
  r._start();
  const chest = (name, ...levels) => s.setBookChest(name.toLowerCase(), { name, books: levels.map(l => `${name.toLowerCase()}:${l}`), at: clock.t });
  return { clock, bot, db, s, r, team, made, chest, stored, reads: () => reads, needs: () => get(db, "kits_needs").books, jobs: () => get(db, "kits_books") || {}, run: () => r._runOrder(s.orders()[0]) };
}
const HELMET = piece("Helmet", "diamond_helmet", ["Protection", 4]), CHEST = piece("Chest", "diamond_chestplate", ["Protection", 4]), LEGS = piece("Legs", "diamond_leggings", ["Protection", 4], ["Overload", 1]);

test("the real number: all pieces of all open kits, less what is there, in level I books too", async t => {
  const x = setup(t, { presets: [HELMET, CHEST, LEGS], orders: 2 });
  x.chest("Overload", 1);
  assert.equal(await x.run(), "waiting");
  assert.deepEqual(x.needs(), [{ name: "Protection", level: 4, n: 6, ones: 48, waited: true }, { name: "Overload", level: 1, n: 1, ones: 1, waited: true }]);
  assert.match(x.jobs()["1:protection:4"].message, /: 6 more Protection IV needed/);
  assert.match(x.s.orders()[0].message, /6 more Protection IV needed/);
  // Lower books are taken off, and it says how many of the lowest level are left to get.
  x.chest("Protection", 4, 4, 3, 2); x.clock.t += 11 * 60000;
  await x.run();
  assert.deepEqual(x.needs()[0], { name: "Protection", level: 4, n: 4, ones: 26, waited: true });
  assert.match(x.jobs()["1:protection:4"].message, /: 13 more Protection II needed/);
});

test("a job goes when the books are there, when no kit wants them, and old ones go at the start", async t => {
  const x = setup(t, { presets: [HELMET, LEGS] });
  const old = (name, level) => ({ id: "job", name, level, count: 1, made: 0, status: "waiting", message: `not enough ${name} books yet: 1 more ${name} I needed` });
  for (const [k, o] of Object.entries({ "1:overload:1": old("Overload", 1), "1:sharpness:5": old("Sharpness", 5), "7:protection:4": old("Protection", 4), "1:protection:4": old("Protection", 4) })) x.s.setBookJob(k, o);
  x.chest("Overload", ...Array(27).fill(1));
  x.r._reportNeeds();
  assert.deepEqual(Object.keys(x.jobs()), ["1:protection:4"], "27 Overload there, no Sharpness wanted, another bot's job");
  assert.deepEqual(x.needs().map(b => b.name), ["Protection"]);
  x.chest("Protection", ...Array(16).fill(1));
  x.r._reportNeeds();
  assert.deepEqual([x.jobs(), x.needs()], [{}, []], "16 level I books make two of level IV");
  x.chest("Protection"); await x.run(); assert.equal(Object.keys(x.jobs()).length, 1);
  x.s.removeOrder(1); x.r._reportNeeds();
  assert.deepEqual([x.jobs(), x.needs()], [{}, []]);
});

test("a started piece in storage and a helper's piece don't ask for books, and one piece isn't counted twice", t => {
  const x = setup(t, { presets: [HELMET, CHEST], orders: 2, stored: [{ name: "diamond_helmet", count: 1, components: [ench("enchantments", [["protection", 4]])] }] });
  assert.equal(x.r._openNeeds()[0].n, 3, "one helmet is finished, the other order still needs one");
  x.team.claims.set("2:0:1", { by: 9, name: "Helper", state: "working" });
  assert.equal(x.r._openNeeds()[0].n, 2);
});

test("what a kit goes without isn't waited for, and what is there goes to the kit that waits", t => {
  const x = setup(t, { presets: [LEGS], orders: 2 });
  x.s.updateOrder(1, { without: [{ g: 1, k: "overload:1", what: "Overload" }] });
  const of = () => x.r._openNeeds().filter(b => b.name === "Overload").map(b => [b.n, b.waited]);
  assert.deepEqual(of(), [[1, true], [1, false]]);
  x.chest("Overload", 1); assert.deepEqual(of(), [[1, false]]);
  x.s.setBookJob("1:overload:1", { name: "Overload", level: 1, status: "waiting", message: "" }); x.r._reportNeeds();
  assert.deepEqual(x.jobs(), {});
});

test("a job taken up again makes what is missing now, not what was missing back then", async t => {
  const x = setup(t, { presets: [HELMET] });
  x.s.setBookJob("1:protection:4", { id: "job", name: "Protection", level: 4, count: 5, made: 2, status: "waiting", message: "" });
  await x.run();
  assert.deepEqual([x.made[0].count, x.made[0].record.count, x.made[0].record.made], [1, 3, 2]);
});

test("while idle only the books are counted again, once a minute, until an order changes", t => {
  const x = setup(t, { presets: [HELMET] });
  x.r._reportNeeds({ idle: true }); const n = x.reads();
  x.chest("Protection", 4); x.r._reportNeeds({ idle: true });
  assert.equal(x.needs().length, 1, "less than a minute ago");
  x.clock.t += 61000; x.r._reportNeeds({ idle: true });
  assert.deepEqual([x.needs(), x.reads()], [[], n]);
  x.s.addOrder({ type: "kit", ref: 1 }); x.r._reportNeeds({ idle: true });
  assert.deepEqual([x.needs()[0].n, x.reads() > n], [1, true]);
});
