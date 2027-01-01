// The choice between gathering, buying and selling something first, with made-up prices.
const test = require("node:test"), assert = require("node:assert/strict"), hand = require("../src/handmade"), { choose, createPace } = require("../src/shop");
const reg = require("prismarine-registry")("26.1");
const PRICES = { quartz: [6, 1], glass: [2, 0.2], leather: [15, 4], diamond: [200, 30], coal: [8, 2], iron_ingot: [20, 8], brewing_stand: [150, 0], sand: [1, 0.1], cobblestone: [1, 0.05], ender_chest: [900, 0], quartz_block: [30, 0] };
const plan = (l, have = new Map(), bring = new Set()) => { const p = hand.plan(reg, l, new Map(have), { bench: false, bring }); return [...p.raw].map(([item, count]) => ({ item, count })).concat([...p.cannot].map(([item, count]) => ({ item, count, cannot: true }))); };
const can = n => { const l = plan([{ item: n, count: 1 }]); return l.length > 0 && l.every(r => !r.cannot); };
const go = (list, money, o = {}) => { const prices = o.prices || PRICES, price = n => prices[n] ? { sells: prices[n][0] !== null, buyEach: prices[n][0], lot: o.lot || 1, most: o.most || o.lot || 1, sellEach: prices[n][1] } : { sells: false, buyEach: null, lot: 1, sellEach: null };
  return choose({ list, money, limit: Infinity, price, stock: Object.keys(prices), sells: Object.keys(prices).filter(n => prices[n][1]), can, raw: plan, pace: createPace({ get: () => null, put() {} }), smelts: l => hand.plan(reg, l, new Map(), { bench: false }).steps.reduce((n, s) => n + (s.kind === "smelt" ? s.count : 0), 0), ...o }); };
const bought = r => Object.fromEntries(r.buy.map(b => [b.item, b.count])), way = (r, n) => r.notes.filter(x => x.item === n).map(x => x.way).join();
test("what can't be gathered is bought first", () => { const r = go([{ item: "glass", count: 64 }, { item: "brewing_stand", count: 1 }], 160); assert.equal(bought(r).brewing_stand, 1); assert.ok((bought(r).glass || 0) <= 5); });
test("parts are bought for what the shop doesn't have, and the rest is gathered", () => { assert.equal(can("observer"), false); const r = go([{ item: "observer", count: 4 }], 1000); assert.equal(bought(r).quartz, 4); assert.deepEqual(r.gather, [{ item: "observer", count: 4 }]); assert.deepEqual(r.cannot, []); assert.equal(r.buy[0].for, "observer"); });
test("no money: gathers what sells best, only as much as needed", () => { const r = go([{ item: "ender_chest", count: 1 }], 100); assert.deepEqual(r.buy, []); assert.ok(r.earn); assert.equal(r.earn.item, "iron_ingot"); assert.ok(r.earn.count * r.earn.each >= 800 && r.earn.count <= 130, JSON.stringify(r.earn)); assert.equal(way(r, "ender_chest"), "earn"); });
test("earning isn't worth it for what is gathered faster", () => { const r = go([{ item: "leather", count: 4 }, { item: "cobblestone", count: 64 }], 0); assert.equal(way(r, "cobblestone"), "gather"); assert.equal(r.gather.find(x => x.item === "cobblestone").count, 64); });
test("buys what saves the most time when money is short", () => { const r = go([{ item: "diamond", count: 2 }, { item: "leather", count: 30 }, { item: "sand", count: 300 }], 460, { prices: { ...PRICES, leather: [5, 1] } }); assert.equal(bought(r).leather, 30); assert.ok(!bought(r).diamond); });
test("the limit holds, for earned money too", () => { const r = go([{ item: "ender_chest", count: 1 }, { item: "quartz", count: 10 }], 5000, { limit: 70 }); assert.deepEqual(bought(r), { quartz: 10 }); assert.equal(r.earn, null); assert.deepEqual(r.cannot, [{ item: "ender_chest", count: 1 }]); assert.match(r.notes.find(n => n.item === "ender_chest").why, /more than may be spent/); });
test("never makes gear to sell it", () => { const r = go([{ item: "ender_chest", count: 1 }], 0, { prices: { ...PRICES, diamond_sword: [9000, 5000] } }); assert.equal(r.earn.item, "iron_ingot"); });
test("whole lots", () => { const r = go([{ item: "quartz", count: 5 }], 200, { lot: 16 }); assert.equal(bought(r).quartz, 16); assert.equal(go([{ item: "quartz", count: 5 }], 90, { lot: 16, prices: { quartz: [6, 0] } }).buy.length, 0); });
test("a click that may buy a whole stack: only when that much may be spent", () => {
  const no = go([{ item: "quartz", count: 5 }], 383, { most: 64, prices: { quartz: [6, 0] } }); assert.equal(no.buy.length, 0); assert.match(no.notes[0].why, /could cost 384|too little money/); assert.deepEqual(bought(go([{ item: "quartz", count: 5 }], 384, { most: 64, prices: { quartz: [6, 0] } })), { quartz: 5 });
  assert.deepEqual(go([{ item: "quartz", count: 5 }], 5000, { most: 64, limit: 383 }).buy, []); const e = go([{ item: "ender_chest", count: 1 }], 100, { most: 64, limit: 5000 }); assert.equal(e.earn, null);
});
test("nothing for sale that helps: says so", () => { const r = go([{ item: "observer", count: 1 }], 1000, { prices: { bread: [3, 1] } }); assert.deepEqual(r.cannot, [{ item: "observer", count: 1 }]); assert.equal(way(r, "observer"), "none"); });
test("real trips change the choice", () => {
  let kept = null; const pace = createPace({ get: () => kept, put: v => { kept = JSON.parse(JSON.stringify(v)); } }), l = [{ item: "sand", count: 640 }], dear = { sand: [1, 0] }; const at = p => way(go(l, 5000, { pace: p, prices: dear }), "sand");
  for (let i = 0; i < 6; i++) pace.note("sand", 640 * 0.02, 640); pace.note("$trip", 1, 1); for (let i = 0; i < 8; i++) pace.note("$trip", 1, 1); assert.equal(at(pace), "gather"); pace.note("sand", 1800, 0); assert.equal(at(pace), "buy"); assert.equal(at(createPace({ get: () => kept, put() {} })), "buy");
});
test("parts it has are used, and planks still come from logs", () => { const have = new Map([["quartz", 1], ["oak_planks", 2]]); assert.equal(hand.raw(reg, [{ item: "observer", count: 1 }], have).some(r => r.cannot), false); assert.equal(hand.raw(reg, [{ item: "observer", count: 1 }]).some(r => r.cannot), true); const p = hand.raw(reg, [{ item: "chest", count: 1 }], have); assert.ok(p.every(r => !/planks/.test(r.item)), JSON.stringify(p)); });
test("sold as a whole, but cheaper from parts: buys the parts it can't gather and makes it", () => {
  const dear = { ...PRICES, observer: [230, 0], redstone: [4, 1] }, r = go([{ item: "observer", count: 32 }], 100000, { prices: dear }); assert.equal(way(r, "observer"), "parts"); assert.ok(bought(r).quartz >= 32 && !bought(r).observer, JSON.stringify(r.buy)); assert.deepEqual(r.gather, [{ item: "observer", count: 32 }]);
  const cheap = go([{ item: "observer", count: 4 }], 1000, { prices: { ...dear, observer: [7, 0] } }); assert.deepEqual(bought(cheap), { observer: 4 }); assert.equal(way(cheap, "observer"), "buy");
});
test("money has a price too: what costs more hours of earning than of gathering is gathered, even with a full purse", () => {
  const l = [{ item: "cobblestone", count: 640 }], at = each => go(l, 1e6, { prices: { ...PRICES, cobblestone: [each, 0] } }); assert.equal(way(at(0.2), "cobblestone"), "buy"); const r = at(60); assert.equal(way(r, "cobblestone"), "gather"); assert.match(r.notes[0].why, /worth .* of gathering \w+/);
});
test("a bucket of water it can have in two minutes isn't bought for hundreds, however full the purse is", () => {
  const r = go([{ item: "water_bucket", count: 1 }, { item: "coal", count: 8 }], 1e6, { prices: { ...PRICES, water_bucket: [500, 80], coal: [30, 2] } }); assert.deepEqual(r.buy, []); assert.equal(way(r, "water_bucket"), "gather"); assert.equal(way(r, "coal"), "gather");
});
test("seeds for a farm: bought as they are, or as the pumpkins they come from, only as many as get planted", () => {
  const l = [{ item: "pumpkin_seeds", count: 12 }], only = go(l, 1000, { prices: { pumpkin: [10, 5], coal: [8, 2] } }), dear = go(l, 1000, { prices: { pumpkin: [10, 5], pumpkin_seeds: [40, 0], coal: [8, 2] } }), cheap = go(l, 1000, { prices: { pumpkin: [10, 5], pumpkin_seeds: [1, 0], coal: [8, 2] } });
  assert.deepEqual(bought(only), { pumpkin: 3 }); assert.deepEqual(only.gather, l); assert.deepEqual(bought(dear), { pumpkin: 3 }); assert.deepEqual(bought(cheap), { pumpkin_seeds: 12 });
});
test("a shop that raises its prices with every purchase: it expects the next price, not the last one", async () => {
  const { createBuyer } = require("../src/shop"); let each = 0.2, t = 0; const costs = [], logs = [], paid = { dirt: 0.2 }, inv = new Map();
  const shop = { price: n => n === "dirt" ? { sells: true, buyEach: paid.dirt, lot: 1, most: 1, step: 64, sellEach: 0 } : { sells: false, buyEach: null, lot: 1, sellEach: null }, items: s => s === "buy" ? ["dirt"] : [], look: async () => ({ ok: true }), balance: async () => 1000, ledger: () => ({ spent: 0, earned: 0 }), state: () => ({ ok: true }),
    buy: async (id, item, n, o) => { costs.push([each * n, o.maxCost]); if (each * n > o.maxCost) { paid.dirt = each; return { got: 0, spent: 0, code: "price-changed", why: "costs more" }; } const spent = each * n; paid.dirt = each; each *= 1.25; return { got: n, spent, code: null }; } };
  const b = createBuyer({ bot: { registry: reg, inventory: { items: () => [], emptySlotCount: () => 30 } }, id: 1, settings: () => ({ shop: true, shopLimit: null, shopKeep: 0 }), team: { carrying: new Map([[1, inv]]) }, purpose: "x", shared: () => ({ shop }), handmade: hand, own: { possible: () => false }, carried: () => 0, plain: () => true, keeps: () => true, pace: createPace({ get: () => null, put() {} }), log: (l, m) => logs.push(m), io: () => ({ check() {}, say() {} }), now: () => t += 1000 });
  for (let k = 0; k < 5; k++) { t += 301000; await b.before([{ item: "dirt", count: 64 }]); } for (const [cost, most] of costs.slice(2)) assert.ok(cost <= most, JSON.stringify(costs)); assert.ok(costs.length === 5 && costs[1][0] > costs[1][1], JSON.stringify(costs));
});
test("only what can't be gathered: nothing else is bought, however long it takes and however much money there is", () => {
  const list = [{ item: "diamond", count: 60 }, { item: "cobblestone", count: 640 }, { item: "glass", count: 64 }, { item: "leather", count: 64 }, { item: "coal", count: 64 }]; assert.ok(go(list, 1e6, { sells: [] }).buy.length > 0, "without the setting it buys some of that");
  const r = go(list, 1e6, { only: true }); assert.deepEqual([r.buy, r.earn, r.cannot], [[], null, []]); assert.deepEqual(r.gather.map(x => [x.item, x.count]), list.map(x => [x.item, x.count]));
  assert.deepEqual(bought(go([{ item: "quartz", count: 4 }, { item: "sand", count: 64 }], 1000, { only: true })), { quartz: 4 });
});
test("only what can't be gathered: of a thing with one part out of reach only that part, also when the shop has the whole", () => {
  const prices = { ...PRICES, observer: [7, 0], cobblestone: [0.01, 0] }, r = go([{ item: "observer", count: 4 }], 1000, { only: true, prices }); assert.deepEqual(bought(r), { quartz: 4 }); assert.deepEqual(r.gather, [{ item: "observer", count: 4 }]); assert.equal(way(r, "observer"), "parts");
  const { quartz, quartz_block, ...none } = prices; assert.deepEqual(bought(go([{ item: "observer", count: 4 }], 1000, { only: true, prices: none })), { observer: 4 }, "the part isn't sold");
  assert.deepEqual(bought(go([{ item: "ender_chest", count: 1 }], 1000, { only: true, can: n => n !== "ender_chest" && can(n) })), { ender_chest: 1 });
});
test("small hauls that took long don't make the next ones smaller: a trip is planned by the work itself", () => {
  let kept = null; const pace = createPace({ get: () => kept, put: v => { kept = v; } }), before = pace.work("cobbled_deepslate"); for (let k = 0; k < 8; k++) pace.note("cobbled_deepslate", 900, 33);
  assert.ok(pace.one("cobbled_deepslate") > 20); assert.ok(pace.work("cobbled_deepslate") <= before); pace.note("sand", 60, 640); pace.note("sand", 60, 640); assert.ok(pace.work("sand") < 0.5, "what goes faster than thought counts");
});
test("a bot that goes to the Nether: the way there counts, so a few are bought and a lot is fetched, and it never goes there for something to sell", () => {
  const over = hand.forBot(() => true), raw = (l, have = new Map(), bring = new Set()) => { const p = over.plan(reg, l, new Map(have), { bench: false, bring }); return [...p.raw].map(([item, count]) => ({ item, count })).concat([...p.cannot].map(([item, count]) => ({ item, count, cannot: true }))); };
  const mine = n => { const l = raw([{ item: n, count: 1 }]); return l.length > 0 && l.every(r => !r.cannot); }, o = { can: mine, raw, prices: { quartz: [6, 1], iron_ingot: [20, 8] } };
  assert.deepEqual(bought(go([{ item: "quartz", count: 4 }], 1000, o)), { quartz: 4 }); assert.equal(way(go([{ item: "quartz", count: 640 }], 1000, o), "quartz"), "gather");
  assert.deepEqual(go([{ item: "observer", count: 4 }], 0, { ...o, only: true }).gather, [{ item: "observer", count: 4 }]);
  for (const n of ["quartz", "observer"]) assert.equal(go([{ item: "ender_chest", count: 1 }], 0, { ...o, prices: { ...PRICES, [n]: [6, 500] } }).earn.item, "iron_ingot", n);
});
