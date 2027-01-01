// What the round every five seconds costs in a big hall, and that keeping what was seen hides nothing.
const test = require("node:test"), assert = require("node:assert");
const { bigHall } = require("./support/big-hall"), { cellAt } = require("./support/world");
const real = Date.now; let skew = 0; Date.now = () => real() + skew; const round = h => { skew += 5000; return h.round(); };
// How much one round does depends on the time it took. Here every reading of the fine clock is a millisecond later, so a busy computer changes nothing.
const { performance } = require("node:perf_hooks"); let ms = 0; performance.now = () => ++ms;

test("a hall nobody works in and nobody looks at: no blocks are worked out, and villagers are still noticed", async t => {
  const h = bigHall(); t.after(() => h.plugin.shutdown()); for (let i = 0; i < 6; i++) assert.equal(round(h).blocks, 0);
  h.add(3); assert.equal(round(h).blocks, 0); const v = await h.view(); assert.equal(v.spots.length, 132); assert.deepEqual(v.spots.filter(s => s.state !== "empty").map(s => s.state), ["look"]);
});
test("with the page open the cells are looked at in pieces, and then only what changed", async t => {
  const h = bigHall(), l = cellAt(7).lectern; t.after(() => h.plugin.shutdown()); await h.view(); const first = round(h).blocks; let all = first, n = 1;
  for (; n < 60; n++) { await h.view(); const b = round(h).blocks; all += b; if (!b) break; }
  assert.ok(n > 1 && first < all / 2, `${first} of ${all} blocks in the first round, ${n} rounds`); assert.ok((await h.view()).spots.every(s => !s.open));
  h.set(l.x, l.y + 1, l.z, "oak_trapdoor", { half: "top", facing: "east", open: "true" }); const again = round(h).blocks;
  assert.ok(again > 0 && again < all / 50, `${again} blocks for one cell`); assert.deepEqual((await h.view()).spots.filter(s => s.open).map(s => s.id), [Object.values(cellAt(7).villager).join(",")]);
});
test("right before the work a cell is looked at anew, however fresh the last answer is", () => {
  const { createHall } = require("../src/hall"), { DEFAULTS } = require("../src/store"), h = bigHall({ cells: 4, bots: 1 }), bot = h.live[0], c = cellAt(0), saved = [];
  const hall = createHall({ id: "h", info: () => ({ x: 2, y: 65, z: 0, radius: 40, dimension: "overworld", spots: h.spots }), lib: () => globalThis.TorikBotLib.trade, server: () => null, store: { spots: () => [], saveSpot: (id, s) => saved.push(s.id), counts: () => ({}), config: () => DEFAULTS, seen: () => ({}) } });
  while (hall.scan(bot)); const s = hall.spots.get(Object.values(c.villager).join(",")); assert.equal(s.open, false);
  h.set(c.lectern.x, c.lectern.y + 1, c.lectern.z, "oak_trapdoor", { half: "top", facing: "east", open: "true" }); hall.scan(bot); assert.equal(s.open, false, "seen a moment ago");
  hall.look(bot, s); assert.equal(s.open, true); h.plugin.shutdown();
});
test("the next cell opens only once a villager has surely kept its new job", () => {
  const { createHall } = require("../src/hall"), { DEFAULTS } = require("../src/store"), hall = createHall({ id: "h", info: () => ({}), lib: () => globalThis.TorikBotLib.trade, server: () => null, store: { spots: () => [], saveSpot() {}, counts: () => ({}), config: () => DEFAULTS, seen: () => ({}) } });
  assert.ok(hall.open(1)); assert.equal(hall.open(2), false); hall.shut(2); assert.equal(hall.open(2), false, "only who opened it shuts it");
  hall.shut(1, 1800); hall.shut(1); assert.equal(hall.open(2), false, "a moment longer"); assert.ok(hall.open(1), "it may go on itself"); hall.shut(1, 1800); skew += 1900; assert.ok(hall.open(2));
  assert.equal(hall.open(1), false); skew += 21000; assert.ok(hall.open(1), "one that got lost doesn't hold the others up for ever"); hall.shut(1); assert.ok(hall.open(2));
});
test("a trading hall of its own: everybody in it becomes a farmer and nobody else; with few villagers left only the kit's books are taken", () => {
  const { createHall } = require("../src/hall"), { DEFAULTS } = require("../src/store"), T = require("../src/targets").books, h = bigHall({ cells: 6, bots: 1 }), bot = h.live[0], plan = h.spots.map((s, i) => i < 3 ? { ...s, farm: true } : s); let kit = {};
  const make = spots => createHall({ id: "h", info: () => ({ x: 2, y: 65, z: 0, radius: 40, dimension: "overworld", spots }), lib: () => globalThis.TorikBotLib.trade, server: () => null, farmersHere: () => 3, kitHere: () => kit, store: { spots: () => [], saveSpot() {}, counts: () => ({}), setCounts() {}, config: () => ({ ...DEFAULTS, price: "any" }), seen: () => ({}) } });
  const id = i => Object.values(cellAt(i).villager).join(","), fill = (hall, l) => { while (hall.scan(bot)); for (const i of l) hall.spots.get(id(i)).state = "look"; }, jobs = hall => [...hall.spots.values()].filter(s => s.farmer).map(s => s.id).sort();
  const own = make(plan); fill(own, [0, 1, 4, 5]); own.assign(bot); own.assign(bot); assert.deepEqual(jobs(own), [id(0), id(1)].sort()); own.spots.get(id(2)).state = "look"; own.assign(bot); assert.equal(jobs(own).length, 3);
  const none = make(plan); fill(none, [3, 4, 5]); for (let i = 0; i < 6; i++) none.assign(bot); assert.equal(jobs(none).length, 0, "nobody in the trading hall yet: the librarians' cells are all needed for books"); const without = make(h.spots); fill(without, [3, 4, 5]); for (let i = 0; i < 6; i++) without.assign(bot); assert.equal(jobs(without).length, 3, "no trading hall: three of them");
  const offer = name => [{ index: 0, pay: "emerald", price: 9, also: "book", alsoCount: 1, gives: "enchanted_book", left: 12, book: [{ key: T.key(name), name, level: 1, max: 1 }] }], s = own.spots.get(id(4)); s.offers = offer("Flame");
  kit = { [`${T.key("Mending")}@1`]: 9 }; assert.ok(own.missing().length > 5); s.state = "open"; assert.ok(own.hold(s), "two left for one book of the kit: anything goes"); s.state = "open"; s.target = null; own.spots.get(id(5)).state = "empty"; assert.equal(own.hold(s), null, "the last one is for the kit"); s.offers = offer("Mending"); assert.ok(own.hold(s)); h.plugin.shutdown();
});
