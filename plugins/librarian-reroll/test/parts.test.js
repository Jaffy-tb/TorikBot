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
  assert.equal(f({ bot: crew }), null); assert.deepEqual(f({ bot: crew, hall: end, shared: { storage, storages: { of: () => own } } }), { api: own, main: false }); assert.equal(f({ hall: {} }), null);
});
test("a hall without a world is nobody's hall", () => {
  const { createHall } = require("../src/hall"), hall = d => createHall({ id: "h", info: () => ({ x: 0, y: 0, z: 0, dimension: d }), lib: () => ({}), server: () => null, store: { spots: () => [], counts: () => ({}), config: () => DEFAULTS, seen: () => ({}) } });
  const bot = d => ({ game: { dimension: d } }); assert.equal(hall(null).here(bot("overworld")), false); assert.equal(hall("the_end").here(bot("overworld")), false); assert.equal(hall("minecraft:the_end").here(bot("the_end")), true);
});
