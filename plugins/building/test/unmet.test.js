// The list of what the bots couldn't get themselves and what they bought.
const test = require("node:test"), assert = require("node:assert"), { createUnmet, blockers, explain } = require("../src/unmet"), hand = require("../src/handmade"), { native } = require("../src/travel");
const reg = require("prismarine-registry")("1.21.4"), GETS = /^(oak_log|cobblestone|sand|dirt|coal|raw_iron|redstone|diamond|obsidian|leather|sugar_cane|white_wool)$/;
const how = { can: n => GETS.test(n), ways: n => hand.ways(reg, n), native };

test("why an item can't be had: the part that is lacking, and where that comes from", () => {
  assert.deepEqual(blockers("observer", how), ["quartz"]); assert.deepEqual(blockers("chest", how), []); assert.equal(explain("chest", how), null);
  assert.match(explain("observer", how).why, /^it is made from nether quartz \(only found in the Nether\)$/); assert.deepEqual(explain("observer", how).parts, ["quartz"]);
  assert.match(explain("brewing_stand", how).why, /blaze rod \(only found in the Nether\)/); assert.equal(explain("quartz", how).why, "only found in the Nether"); assert.equal(explain("chorus_fruit", how).why, "only found in the End");
  const ender = explain("ender_chest", how); assert.match(ender.why, /Nether/); assert.match(ender.why, /endermen/); assert.equal(explain("string", how).why, "it comes from spiders, and the bots don't hunt those"); assert.equal(explain("sculk", how).why, "the bots have no way to find it");
});
test("no item of the game takes long to explain", () => { const t = Date.now(); for (const n of Object.keys(reg.itemsByName)) explain(n, how); assert.ok(Date.now() - t < 8000, `${Date.now() - t} ms`); });

test("what is missing comes and goes, trips that failed count, and it lasts over a restart", () => {
  let t = 1000; const u = createUnmet({ now: () => t }), why = n => n === "observer" ? "made from quartz" : null;
  u.look({ left: new Map([["observer", 4], ["dirt", 100], ["carrot", 32]]), why }); assert.deepEqual(u.view().missing.map(x => [x.item, x.left, x.never]), [["observer", 4, true]]); assert.ok(u.changed());
  u.tried("carrot", false, { why: "found none near 100 64 -200", retry: t + 60000, left: 32 }); u.tried("carrot", false, { why: "found none near 100 64 -200", retry: t + 60000 }); u.look({ left: new Map([["observer", 4], ["carrot", 30]]), why });
  const c = u.view().missing.find(x => x.item === "carrot"); assert.deepEqual([c.left, c.never, c.tries, c.again], [30, false, 2, 60000]); assert.ok(!/\d{2}/.test(c.why), c.why);
  const v = createUnmet({ saved: JSON.parse(JSON.stringify(u.dump())), now: () => t }); assert.ok(!u.changed()); assert.equal(v.view().missing.length, 2);
  v.tried("carrot", true); v.look({ left: new Map([["observer", 0]]), why }); const w = v.view(); assert.deepEqual(w.missing, []); assert.deepEqual(w.there.map(x => [x.item, x.most, x.bought]), [["observer", 4, false]]);
  v.look({ left: new Map([["observer", 2]]), why: () => null }); assert.deepEqual([v.view().missing, v.view().there], [[], []]);   // it can be got after all
});
test("what storage says can't be had is on it too, and a failed trip doesn't hide it", () => {
  const u = createUnmet(); u.look({ left: new Map([["bookshelf", 15]]), told: new Map([["bookshelf", "making it uses up books"]]) }); u.tried("bookshelf", false, { why: "no" }); assert.deepEqual(u.view().missing.map(x => [x.item, x.never, x.why]), [["bookshelf", true, "making it uses up books"]]);
});
test("purchases: how many, for how much and why, all of them", () => {
  const u = createUnmet(); u.bought("quartz", { for: "observer", must: true, why: "only found in the Nether" }); u.bought("dirt", { why: "gathering takes about 5 minutes" }); u.look({ left: new Map([["observer", 4]]), why: () => "made from quartz" }); u.look({ left: new Map() });
  const v = u.view({ shop: true, ledger: { spent: 130, last: [], items: { dirt: { count: 64, spent: 8 }, quartz: { count: 4, spent: 100 }, sand: { count: 1, spent: 2 } } } });
  assert.deepEqual(v.bought.map(x => [x.item, x.count, x.cost, x.must, x.for]), [["quartz", 4, 100, true, "observer"], ["dirt", 64, 8, false, null], ["sand", 1, 2, null, null]]); assert.equal(v.earlier, 20); assert.equal(v.there[0].bought, true);
  assert.deepEqual(u.view({ ledger: { spent: 9, last: [{ item: "sand", count: 1, spent: 4 }, { item: "sand", count: 2, spent: 5 }, { item: "coal", count: 9, earned: 9 }] } }).bought.map(x => [x.item, x.count, x.cost]), [["sand", 3, 9]]);   // an older Shop plugin
});
test("the shop's answer stands beside it only while buying is on", () => {
  const u = createUnmet(); u.look({ left: new Map([["observer", 4]]), why: () => "made from quartz" }); const notes = new Map([["observer", { way: "none", why: "the shop doesn't sell it" }]]);
  assert.equal(u.view({ notes }).missing[0].shop, null); assert.equal(u.view({ notes, shop: true }).missing[0].shop.way, "none");
});
test("an error in it stops nothing", () => { const said = [], u = createUnmet({ log: e => said.push(e) }); u.look(null); u.look({ left: new Map([["a", 1]]), why: () => { throw new Error("x"); } }); u.tried("a", false, null); u.bought("a", null); assert.ok(said.length >= 2); });
test("a bot that goes to the Nether takes what is found there for raw, any other bot doesn't", () => {
  const over = hand.forBot(() => true), not = hand.forBot(() => false), of = (h, item) => h.raw(reg, [{ item, count: 4 }], new Map([["crafting_table", 1]]), { home: true });
  assert.deepEqual(of(over, "observer").filter(r => r.item === "quartz"), [{ item: "quartz", count: 4 }]); assert.ok(of(over, "observer").every(r => !r.cannot));
  for (const h of [hand, not]) assert.ok(of(h, "observer").some(r => r.cannot)); assert.deepEqual(of(over, "glowstone"), [{ item: "glowstone_dust", count: 16 }]);
  assert.deepEqual([over.isRaw("quartz"), not.isRaw("quartz"), hand.isRaw("quartz"), over.madeOnly(reg, "glowstone")], [true, false, false, true]);
  assert.equal(over.raw(reg, [{ item: "brewing_stand", count: 1 }]).some(r => r.cannot), true, "blaze rods are still out of reach");
  // A few pieces from over there are no reason to go for more when wood and stone from here do.
  for (const [item, have] of [["crafting_table", ["crimson_planks", 3]], ["furnace", ["blackstone", 5]]]) assert.ok(over.raw(reg, [{ item, count: 1 }], new Map([have])).every(r => !/crimson|blackstone/.test(r.item)), item);
  assert.throws(() => hand.forBot(() => true).plan(null, [{ item: "x", count: 1 }], new Map())); assert.equal(hand.isRaw("quartz"), false, "an error in between leaves nothing behind");
});
