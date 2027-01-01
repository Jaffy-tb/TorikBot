// The parts that need no server: books and prices, the shape of a spot, settings.
const test = require("node:test"), assert = require("node:assert");
const targets = require("../src/targets"), { spotOf, passable, standsFor } = require("../src/place"), { validate, DEFAULTS } = require("../src/store"), { options, affordable } = require("../src/supplies");
const list = targets.books.ALL.map(id => ({ id, name: targets.books.displayName(id), max: targets.books.MAX[id] })), all = targets.catalogue({ list });
const book = (name, level, price) => ({ pay: "emerald", price, also: "book", alsoCount: 1, gives: "enchanted_book", count: 1, left: 12, used: 0, book: [{ key: targets.books.key(name), name, level }] });

test("without the server's word, every vanilla book but the three that librarians never sell", () => {
  const w = targets.wanted(all, DEFAULTS); assert.equal(w.length, list.length - 3); assert.ok(!w.some(t => t.name === "Wind Burst")); assert.equal(w.find(t => t.name === "Sharpness").level, 5);
});
test("the server's own books come from its tags, and books seen on offer are added", () => {
  const reg = [...list, { id: "blindness", name: "Blindness", max: 3 }, { id: "secret", name: "Secret", max: 1 }], packet = { tags: [{ tagType: "minecraft:item", tags: [] }, { tagType: "minecraft:enchantment", tags: [{ tagName: "minecraft:tradeable", entries: [reg.length - 2, 0] }, { tagName: "minecraft:double_trade_price", entries: [reg.length - 2] }] }] };
  const t = targets.readTags(packet, reg); assert.deepEqual(t, { tradeable: ["blindness", reg[0].id], double: ["blindness"] });
  const books = targets.catalogue({ list: reg, ...t }, { newone: { name: "New One", max: 2 }, secret: { name: "Secret", max: 1 } }), names = targets.wanted(books, DEFAULTS).map(b => b.name);
  assert.deepEqual(names.sort(), [reg[0].name, "Blindness", "New One", "Secret"].sort()); assert.equal(books.find(b => b.name === "Blindness").double, true); assert.equal(targets.readTags({ tags: [] }, reg), null);
});
test("takes the highest level at a good price, and any price after many tries", () => {
  const w = targets.wanted(all, DEFAULTS), m = (o, dry = 0, s = DEFAULTS) => targets.match([o], w, s, dry)?.target.name;
  assert.deepEqual(targets.priceRange(1), [5, 19]); assert.deepEqual(targets.priceRange(5), [17, 64]); assert.deepEqual(targets.priceRange(1, true), [10, 38]);
  assert.equal(m(book("Sharpness", 5, 30)), "Sharpness"); assert.equal(m(book("Sharpness", 4, 14)), undefined); assert.equal(m(book("Sharpness", 5, 60)), undefined); assert.equal(m(book("Sharpness", 5, 60), 450), "Sharpness");
  assert.equal(m(book("Mending", 1, 24)), "Mending"); assert.equal(m(book("Mending", 1, 38)), undefined); assert.equal(m(book("Mending", 1, 38), 0, { ...DEFAULTS, price: "any" }), "Mending"); assert.equal(m(book("Mending", 1, 24), 9999, { ...DEFAULTS, price: "max", maxPrice: 12 }), undefined);
  assert.equal(targets.match([{ pay: "paper", gives: "emerald", price: 24 }], w, DEFAULTS), null);
});
test("own rules per book, and levels that are lower than the highest", () => {
  const s = validate({ books: { mending: { skip: true }, sharpness: { level: 3 }, windburst: {} }, level: "near" }), w = targets.wanted(all, s);
  assert.ok(!w.some(t => t.key === "mending")); assert.equal(w.find(t => t.key === "sharpness").level, 3); assert.equal(w.find(t => t.key === "power").level, 4); assert.equal(w.find(t => t.key === "flame").level, 1); assert.ok(w.some(t => t.key === "windburst"), "one that isn't on the list can be added");
});
test("the estimate of tries left is near what really happens", () => {
  const w = targets.wanted(targets.catalogue({ list: list.slice(0, 12) }), { ...DEFAULTS, level: "any", price: "any" }), guess = targets.triesLeft(w, w.length, { ...DEFAULTS, level: "any", price: "any" }); let sum = 0;
  for (let r = 0; r < 400; r++) { const left = new Set(w.map(t => t.key)); while (left.size) { sum++; if (Math.random() < 2 / 3) left.delete(w[Math.floor(Math.random() * w.length)].key); } }
  assert.ok(Math.abs(guess - sum / 400) < sum / 400 * 0.15, `${guess} and ${sum / 400}`); assert.equal(targets.triesLeft([], 40, DEFAULTS), 0);
  const big = targets.wanted(all, DEFAULTS), t = Date.now(); assert.ok(targets.triesLeft(big, 138, DEFAULTS) > 1000); assert.ok(Date.now() - t < 50);
});
test("pays with paper before emeralds, and knows what it can't pay", () => {
  const offers = [book("Mending", 1, 20), { index: 1, pay: "emerald", price: 9, also: null, gives: "bookshelf", left: 12 }, { index: 2, pay: "paper", price: 24, also: null, gives: "emerald", left: 16 }], have = bag => n => bag[n] || 0;
  assert.equal(affordable(offers, have({ paper: 24, emerald: 64 })).pay, "paper"); assert.equal(affordable(offers, have({ emerald: 10 })).gives, "bookshelf"); assert.equal(affordable(offers, have({ emerald: 8, paper: 23 })), null); assert.equal(affordable([offers[0]], have({ emerald: 64 })), null, "a book is needed too"); assert.equal(options([{ ...offers[2], left: 0 }]).length, 0);
});

// ---- A spot, drawn as blocks: stone everywhere but the cells named here.
const FULL = [[0, 0, 0, 1, 1, 1]], KINDS = { air: [], stone: FULL, lectern: [[0, 0, 0, 1, 0.125, 1], [0.25, 0.125, 0.25, 0.75, 0.875, 0.75], [0, 0.9, 0, 1, 1.1, 1]], slab: [[0, 0, 0, 1, 0.5, 1]], shut: [[0, 0.8125, 0, 1, 1, 1]], open: [[0, 0, 0, 0.1875, 1, 1]], glass: FULL };
const world = map => (x, y, z) => { const n = map[`${x},${y},${z}`] || "stone"; return { name: n === "slab" ? "stone_slab" : n === "shut" || n === "open" ? "oak_trapdoor" : n, boxes: KINDS[n], props: {} }; };
const aisle = {}; for (let x = -3; x <= 3; x++) for (let z = 2; z <= 4; z++) for (const y of [0, 1]) aisle[`${x},${y},${z}`] = "air";
const cell = { x: 0, y: 0, z: 0 }, hall = more => world({ ...aisle, "0,0,0": "air", "0,1,0": "air", "0,0,1": "lectern", "0,1,1": "shut", "0,-1,1": "slab", ...more });
test("a closed cell with its lectern in front and a trapdoor above", () => {
  const r = spotOf(hall(), cell); assert.deepEqual(r.spot.lectern, { x: 0, y: 0, z: 1 }); assert.deepEqual(r.spot.stands[0], { x: 0, y: 0, z: 2 }); assert.equal(r.spot.open, false);
  assert.equal(spotOf(hall({ "0,1,1": "open" }), cell).spot.open, true); assert.equal(spotOf(hall({ "0,1,1": "air" }), cell).spot.open, true); assert.equal(spotOf(hall({ "0,0,1": "air" }), cell).spot.open, false);
});
test("finds the place for a lectern that isn't there yet", () => {
  assert.deepEqual(spotOf(hall({ "0,0,1": "air", "0,1,1": "air" }), cell).spot.lectern, { x: 0, y: 0, z: 1 }); assert.match(spotOf(hall({ "0,0,1": "stone" }), cell).why, /no room/);
});
test("a villager that can walk around isn't in a spot", () => {
  assert.match(spotOf(hall({ "1,0,0": "air", "1,1,0": "air" }), cell).why, /closed cell/); assert.match(spotOf(hall({ "0,0,1": "air", "0,1,1": "air", "1,0,0": "air", "1,1,0": "air" }), cell).why, /closed cell/);
});
test("the lectern beside the villager, and a stand on slabs", () => {
  const side = world({ ...aisle, "0,0,0": "air", "0,1,0": "air", "0,1,1": "air", "1,0,0": "lectern", "1,0,1": "air", "1,1,1": "air" }), r = spotOf(side, cell); assert.deepEqual(r.spot?.lectern, { x: 1, y: 0, z: 0 }); assert.equal(r.spot.open, false);
  const slabs = {}; for (let x = -3; x <= 3; x++) for (let z = 2; z <= 4; z++) { slabs[`${x},0,${z}`] = "slab"; slabs[`${x},2,${z}`] = "air"; } assert.ok(standsFor(hall({ ...slabs, "0,1,1": "air" }), cell, { x: 0, y: 0, z: 1 }).length);
  assert.equal(passable(hall(), 0, 0, 2), true); assert.equal(passable(hall(), 5, 0, 5), false);
});
test("no commands with coordinates, no nonsense", () => {
  assert.throws(() => validate({ homeCommand: "/tp 1 2 3" }), /coordinates/); assert.throws(() => validate({ homeCommand: "home" }), /starts with/); assert.throws(() => validate({ maxPrice: 65 })); assert.throws(() => validate({ level: "best" })); assert.equal(validate({ homeCommand: "/warp hall" }).homeCommand, "/warp hall"); assert.deepEqual(validate({ books: { "../x": { skip: true }, power: { level: "" } } }).books, { power: {} });
});

test("which storage a hall may use: the bot's own, else the main one in the same world, none for a bot on its own", () => {
  const { storageFor } = require("../src/reach"), storage = { main: 1 }, own = { own: 1 }, end = { dimension: "minecraft:the_end" }, home = { dimension: "overworld" }, crew = { torikAlone: () => true };
  const f = (o = {}) => storageFor({ bot: {}, id: 1, hall: home, shared: { storage }, storageIn: "overworld", ...o });
  assert.deepEqual(f(), { api: storage, main: true }); assert.equal(f({ hall: end }), null); assert.equal(f({ hall: end, storageIn: null }), null, "never seen counts as the overworld");
  assert.deepEqual(f({ storageIn: null }), { api: storage, main: true }); assert.deepEqual(f({ hall: end, storageIn: "the_end" }), { api: storage, main: true });
  assert.equal(f({ bot: crew }), null); assert.deepEqual(f({ bot: crew, hall: end, shared: { storage, storages: { of: () => own } } }), { api: own, main: false, db: null }); assert.equal(f({ hall: {} }), null);
});
test("a hall without a world is nobody's hall", () => {
  const { createHall } = require("../src/hall"), hall = d => createHall({ id: "h", info: () => ({ x: 0, y: 0, z: 0, dimension: d }), lib: () => ({}), server: () => null, store: { spots: () => [], counts: () => ({}), config: () => DEFAULTS, seen: () => ({}) } });
  const bot = d => ({ game: { dimension: d } }); assert.equal(hall(null).here(bot("overworld")), false); assert.equal(hall("the_end").here(bot("overworld")), false); assert.equal(hall("minecraft:the_end").here(bot("the_end")), true);
});

test("farmers: two wanted crops at first, one after many tries; one more farmer when none of the grown ones buys pumpkins", () => {
  const F = require("../src/farmers"), o = (...n) => n.map(pay => ({ pay, price: 20, gives: "emerald" })), all = ["potato", "carrot", "pumpkin"], grown = (...n) => ({ state: "locked", offers: [...o(...n), { pay: "emerald", gives: "bread" }, { pay: "emerald", gives: "apple" }] });
  assert.equal(F.fits(o("potato", "carrot"), all), true); assert.equal(F.fits(o("potato", "wheat"), all), false); assert.equal(F.fits(o("potato", "wheat"), all, 60), true); assert.equal(F.fits(o("beetroot", "wheat"), all, 60), false); assert.equal(F.fits(o("beetroot", "wheat"), all, 180), true);
  assert.equal(F.fits(o("potato", "wheat"), ["potato"]), true); assert.equal(F.wanted(0, [], all), 0); assert.equal(F.wanted(3, [], all), 3); assert.equal(F.wanted(2, [grown("potato"), grown("carrot")], all), 3); assert.equal(F.wanted(2, [grown("potato"), grown("pumpkin")], all), 2);
  assert.equal(F.wanted(2, [grown("potato"), { state: "found", offers: o("carrot") }], all), 2); assert.equal(F.wanted(2, [grown("potato"), grown("carrot")], ["potato"]), 2); assert.equal(F.wanted(1, [1, 2, 3, 4].map(() => grown("potato")), all), 4, "three more at most");
});
test("settings for farmers and crops", () => {
  const { validate, DEFAULTS } = require("../src/store"); assert.equal(validate({}).farmers, null); assert.equal(validate({ farmers: "" }).farmers, null); assert.equal(validate({ farmers: "2" }).farmers, 2); assert.throws(() => validate({ farmers: -1 }), /Farmers/);
  assert.deepEqual(validate({ crops: ["melon", "gold", "potato"] }).crops, ["potato", "melon"]); assert.equal(validate({ keepCrops: "0" }).keepCrops, 0); assert.throws(() => validate({ keepCrops: "x" }), /Crops/); assert.equal(validate({}).shop, false); assert.equal(DEFAULTS.keepCrops, 128);
});
test("goes to the hall's chest with bought books only when the bag is nearly full", async () => {
  const { createSupplies } = require("../src/supplies"); let items = [], free = 30, opened = 0;
  const bot = { inventory: { items: () => items } }, info = { chests: [{ x: 1, y: 0, z: 0 }], x: 0, y: 0, z: 0, dimension: "the_end" }, trade = { inventory: { countInInventory: (b, n) => items.filter(i => i.name === n).length, emptyInventorySlots: () => free, plain: () => true, putIntoChest: async (b, w, pick) => { items = items.filter(i => !pick(i)); } }, chests: { useChest: async (b, c, o, fn) => { opened++; return { value: await fn({}) }; } } };
  const s = createSupplies({ bot, id: 1, hall: { info: () => info, spots: new Map(), lent: () => [], copies: () => 0 }, store: { config: () => DEFAULTS, named: () => ({}) }, lib: () => trade, shared: () => ({}), storage: () => null, run: { check() {}, rethrow() {} }, say() {}, log() {} });
  await s.unload(); items = [{ name: "enchanted_book" }]; await s.unload(); assert.equal(opened, 0, "room enough: it stays in the hall");
  free = 3; items = [{ name: "paper" }]; await s.unload(); assert.equal(opened, 0, "nothing to put away"); items = [{ name: "enchanted_book" }, { name: "bookshelf" }, { name: "paper" }]; await s.unload(); assert.equal(opened, 1); assert.deepEqual(items.map(i => i.name), ["paper"]);
});
test("books that were just bought go to the Drop-Off at once, also right after a trip with emeralds", async () => {
  const { createSupplies } = require("../src/supplies"); let items = [{ slot: 1, name: "emerald", count: 64 }], stowed = []; const chest = { x: 1, y: 0, z: 0 };
  const inventory = { countInInventory: (b, n) => items.filter(i => i.name === n).reduce((a, i) => a + i.count, 0), playerSlots: () => [], putIntoChest: async (b, w, pick) => { items = items.filter(i => !pick(i)); } }, chests = { dumpChestName: () => "dumpchest", withNamedChest: async (b, o, fn) => { await fn({ slots: [] }); return { problems: [], found: chest }; } };
  const s = createSupplies({ bot: { inventory: { items: () => items } }, id: 1, hall: { info: () => ({ x: 0, y: 0, z: 0 }), spots: new Map(), missing: () => [], lent: () => [], copies: () => 4 }, store: { config: () => DEFAULTS }, lib: () => ({ inventory, chests }), shared: () => ({}), storage: () => ({ main: false }), run: { check() {}, rethrow() {} }, say() {}, log() {}, stowing: () => { const n = items.filter(i => i.name === "enchanted_book").length; return () => stowed.push(n); } });
  assert.equal(await s.bank(), 64); items = [{ slot: 2, name: "enchanted_book", count: 1 }]; await s.bank(); assert.equal(items.length, 1, "not every few seconds"); await s.bank(true); assert.equal(items.length, 0); assert.deepEqual(stowed, [1]);
});
test("which finished books to buy: the ones there are fewest of, cheap ones first, within the emeralds, the room and a day's limit", () => {
  const Database = require("better-sqlite3"), { createStock } = require("../src/stock"), own = new Database(":memory:"), T = targets.books; let clock = 1e12, counts = {}, keep = 3;
  own.exec("CREATE TABLE chests(id INTEGER,enabled,role); CREATE TABLE chest_contents(chest_id,item_name,item_json,count); INSERT INTO chests VALUES(1,1,'storage'),(2,1,'food')");
  const put = (id, lvl, chest = 1) => own.prepare("INSERT INTO chest_contents VALUES(?,'enchanted_book',?,1)").run(chest, JSON.stringify({ name: "enchanted_book", components: [{ type: "stored_enchantments", data: { enchantments: [{ id: list.findIndex(e => e.id === id), level: lvl }] } }] }));
  const spot = (id, name, level, price, more = {}) => [id, { id, state: "locked", target: T.key(name), offers: [{ ...book(name, level, price), index: 1 }], ...more }];
  const spots = new Map([spot("a", "Mending", 1, 20), spot("b", "Sharpness", 5, 40), spot("c", "Flame", 1, 10), spot("d", "Unbreaking", 3, 5, { state: "found" }), spot("e", "Power", 5, 5, { rests: { book: 2e12 } })]);
  const s = createStock({ hall: { spots, books: () => ({ all }), copies: () => keep, counts: () => counts, addCounts: c => { counts = { ...counts, ...c }; } }, storage: () => ({ main: false, db: own }), namer: () => T.enchantNamer(list), now: () => clock });
  put("mending", 1); put("mending", 1); put("sharpness", 4); put("sharpness", 5); put("flame", 1, 2);
  const have = () => Object.fromEntries(s.list().map(x => [x.s.id, x.have])), plan = (...a) => Object.fromEntries(s.plan(...a).map(x => [x.s.id, x.n]));
  assert.deepEqual(have(), { a: 2, b: 1, c: 0, e: 0 }, "a lower level isn't the same book, and food chests aren't storage");
  assert.deepEqual(plan(1000, 12, 12), { a: 1, b: 2, c: 3 }); assert.deepEqual(plan(20, 12, 12), { c: 2 }); assert.deepEqual(plan(27, 12, 0), { c: 1 }, "a bookshelf for the plain books is paid too"); assert.deepEqual(plan(1000, 1, 12), { c: 1 }); assert.deepEqual(plan(9, 12, 12), {}); spots.set(...spot("f", "Looting", 3, 60)); assert.deepEqual(plan(59, 12, 12), { c: 1 }, "saves up for the scarce one"); assert.deepEqual(plan(70, 12, 12), { c: 1, f: 1 }); spots.delete("f");
  s.note(s.plan(1000, 12, 12).find(x => x.s.id === "c"), 3); assert.equal(have().c, 3, "put away, not on the list yet"); clock += 16 * 60000; assert.equal(have().c, 0); assert.equal(plan(1000, 12, 12).c, undefined, "three wanted, three bought today: the list doesn't know them, but no more are bought"); assert.deepEqual(s.gone().map(({ x, n }) => [x.s.id, n]), [["c", 3]]);
  clock += 24 * 3600000; assert.equal(plan(1000, 12, 12).c, 3); keep = 0; assert.deepEqual(plan(1000, 12, 12), {});
  // A kit for the base: its books first, in its number, and no emeralds for others until all of them are there.
  keep = 3; let kit = { [`${T.key("Mending")}@1`]: 9 }; const k = createStock({ hall: { spots, books: () => ({ all }), copies: () => keep, kit: () => kit, counts: () => ({}), addCounts() {} }, storage: () => ({ main: false, db: own }), namer: () => T.enchantNamer(list), now: () => clock }), kits = (...a) => Object.fromEntries(k.plan(...a).map(x => [x.s.id, x.n]));
  assert.deepEqual(kits(1000, 20, 20), { a: 7 }); assert.deepEqual(kits(50, 20, 20), { a: 2 }); assert.deepEqual(kits(19, 20, 20), {}, "saves up for it"); spots.get("a").rests = { book: clock + 1000 }; assert.deepEqual(kits(1000, 20, 20), {}, "also while it is sold out"); spots.get("a").rests = null; kit = {}; assert.deepEqual(kits(1000, 12, 12), { a: 1, b: 2, c: 3 });
  // Boots need one, the hall keeps four: one is bought, it goes into the boots, and the list never learns of the others.
  kit = { [`${T.key("Flame")}@1`]: 1 }; keep = 4; let day = {}, inBag = []; const f = createStock({ hall: { spots, books: () => ({ all }), copies: () => keep, kit: () => kit, counts: () => day, addCounts: c => { day = { ...day, ...c }; } }, storage: () => ({ main: false, db: own }), namer: () => T.enchantNamer(list), bag: () => inBag, now: () => clock });
  const round = first => { const l = f.plan(1000, 12, 12, first); for (const x of l) f.note(x, x.n); clock += 16 * 60000; return l.find(x => x.s.id === "c")?.n || 0; };
  assert.equal(round(true), 1, "for the boots"); kit = {}; assert.equal(round(true), 0, "one is enough while others wait for their librarian"); assert.equal(round(true), 0); assert.equal(day.bought.n[`${T.key("Sharpness")}@5`] || 0, 0, "there is one Sharpness V already");
  assert.equal(round(false), 4, "all locked: the four to keep, the one in the boots doesn't count"); assert.equal(round(false) + round(false) + round(false), 0, "and not again when the list doesn't show them");
  kit = { [`${T.key("Flame")}@1`]: 1 }; assert.equal(round(false), 1, "a new kit"); clock += 24 * 3600000; kit = {};
  inBag = [1, 1, 1].map(level => ({ name: "enchanted_book", count: 1, components: [{ type: "stored_enchantments", data: { enchantments: [{ id: list.findIndex(e => e.id === "flame"), level }] } }] })); assert.equal(f.list().find(x => x.s.id === "c").have, 3, "in the bag"); assert.equal(round(false), 1);
  // As it went live: one in storage, three more bought, the hall's job starts anew while they are in the bag, and they reach storage 10 or 20 minutes later.
  for (const late of [10, 20]) {
    day = {}; kit = {}; const books = n => Array.from({ length: n }, (_, slot) => ({ slot, name: "enchanted_book", count: 1, components: [{ type: "stored_enchantments", data: { enchantments: [{ id: list.findIndex(e => e.id === "looting"), level: 3 }] } }] })); keep = 4; inBag = []; spots.clear(); spots.set(...spot("l", "Looting", 3, 26)); own.exec("DELETE FROM chest_contents"); put("looting", 3);
    const make = () => createStock({ hall: { spots, books: () => ({ all }), copies: () => keep, kit: () => kit, counts: () => day, addCounts: c => { day = { ...day, ...c }; } }, storage: () => ({ main: false, db: own }), namer: () => T.enchantNamer(list), bag: () => inBag, now: () => clock });
    const one = make(), [x] = one.plan(1000, 12, 12); assert.equal(x.n, 3); one.note(x, 3); inBag = books(3); clock += late * 60000; const two = make(); assert.equal(two.list()[0].have, 4); const done = two.stowing(); inBag = []; done(); day = { ...day, bought: null };   // the day's limit is not what holds it back
    clock += 14 * 60000; assert.equal(make().list()[0].have, 4, "in the Drop-Off, not on the list"); assert.deepEqual(make().plan(1000, 12, 12), []);
  }
  assert.equal(validate({ copies: "" }).copies, null); assert.equal(validate({ copies: "6" }).copies, 6); assert.throws(() => validate({ copies: -1 }));
});
test("what the fields still need stays in storage, on top of what is kept anyway", () => {
  const { createSupplies } = require("../src/supplies"); let need = [], waits = false, build = 7; const building = { planting: b => (assert.equal(b, 7), need) }, chest = { id: 1, x: 1, y: 0, z: 1 }, trade = { inventory: {}, chests: {} };
  const s = createSupplies({ bot: {}, id: 1, hall: { info: () => ({ x: 0, y: 0, z: 0, build }), spots: new Map(), farmerSpots: () => [{ state: waits ? "found" : "locked" }] }, store: { config: () => DEFAULTS }, lib: () => trade, shared: () => ({ building }), storage: () => ({ api: { sources: n => n === "potato" ? [{ chest, count: 300 }, { chest, count: 100 }] : [] } }), run: {} });
  assert.equal(s.spare("potato"), 272); need = [{ item: "potato", count: 200 }, { item: "potato", count: 50 }, { item: "carrot", count: 301 }]; assert.equal(s.spare("potato"), 22); waits = true; assert.equal(s.spare("potato"), 118, "farmers that wait don't come before the field");
  need = [{ item: "potato", count: 999 }]; assert.equal(s.spare("potato"), 0); need = null; assert.equal(s.spare("potato"), 368); delete building.planting; assert.equal(s.spare("potato"), 368, "an older Base building"); building.planting = () => { throw new Error("no"); }; assert.equal(s.spare("potato"), 368); build = null; assert.equal(s.spare("potato"), 368);
});

test("whoever brings villagers gets one cell at a time, and nobody else touches it until it is given back", () => {
  const { createHall } = require("../src/hall"), cell = (x, z, farm) => ({ villager: { x, y: 0, z: z * 3 }, lectern: { x, y: 0, z: z * 2 }, stand: { x, y: 0, z }, farm }); let t = 1000;
  const h = createHall({ id: "h", info: () => ({ x: 0, y: 0, z: 0, dimension: "the_end", spots: [cell(0, 1, false), cell(6, 1, false), cell(12, 1, true), cell(18, 1, true), cell(24, 1, true)] }), lib: () => ({}), server: () => null, now: () => t, store: { spots: () => [], saveSpot() {}, counts: () => ({}), setCounts() {}, config: () => DEFAULTS, seen: () => ({}) } });
  const l = h.cells(); assert.deepEqual(l.map(c => c.farm), [true, true, false, false, true], "two farmers, the books, the other farmers"); assert.ok(l.every(c => c.wanted && c.empty && !c.busy && !c.filling)); const [a, b] = l;
  assert.equal(h.fill(a.id, "rail"), true); assert.equal(h.fill(a.id, "rail"), true, "renewed"); assert.equal(h.fill(a.id, "other"), false); assert.equal(h.fill(b.id, "rail"), false, "one at a time"); assert.equal(h.fill("9,9,9", "rail"), false);
  assert.equal(h.open(1), false, "no other cell opens meanwhile"); assert.equal(h.claim(h.spots.get(a.id), 1), false); assert.equal(h.cells().find(c => c.id === a.id).filling, true);
  assert.equal(h.filled(a.id, "other"), false); assert.equal(h.filled(a.id, "rail"), true); assert.equal(h.open(1), true); h.shut(1); assert.equal(h.claim(h.spots.get(a.id), 1), true); assert.equal(h.cells().find(c => c.id === a.id).busy, true); assert.equal(h.fill(a.id, "rail"), false, "somebody works there"); h.release(1);
  assert.equal(h.fill(b.id, "rail", 1000), true); t += 2000; assert.equal(h.cells().find(c => c.id === b.id).filling, false, "whoever stops asking for it loses it"); assert.equal(h.fill(b.id, "other"), true);
});
