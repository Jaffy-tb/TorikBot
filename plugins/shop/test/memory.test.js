// What was spent, by item: all of it, also what an older version only had in its last few.
const test = require("node:test"), assert = require("node:assert"), memory = require("../src/memory");
function db(start = {}) { const m = new Map(Object.entries(start)); return { m, prepare: q => /^SELECT/.test(q) ? { get: k => { const v = m.get(k ?? /key='(\w+)'/.exec(q)?.[1]); return v === undefined ? undefined : { value: v }; } } : { run: (...a) => m.set(a.length > 1 ? a[0] : /'(\w+)'/.exec(q)[1], a.at(-1)) } }; }
test("every purchase adds up by item, however many there are, and sales don't", () => {
  const d = db(), mem = memory.create({ db: d, ctx: { db: d } }.db, () => "x"); for (let i = 0; i < 40; i++) mem.note("building:1", { spent: 1.25, item: "dirt", count: 10, bot: 1 }); mem.note("building:1", { spent: 100, item: "quartz", count: 4, bot: 2 }); mem.note("building:1", { earned: 50, item: "coal", count: 64, bot: 2 });
  const l = mem.spent("building:1"); assert.equal(l.last.length, 30); assert.deepEqual(l.items, { dirt: { count: 400, spent: 50 }, quartz: { count: 4, spent: 100 } }); assert.equal(l.spent, 150); assert.equal(mem.spent("other").items, null);
});
test("a ledger from before begins with the last few it still has", () => {
  const d = db({ shop_ledger: JSON.stringify({ a: { spent: 500, earned: 9, day: "", daySpent: 0, dayEarned: 0, last: [{ item: "sand", count: 64, spent: 8 }, { item: "coal", count: 5, earned: 9 }] } }) }), mem = memory.create(d, () => "x"); mem.note("a", { spent: 2, item: "sand", count: 16, bot: 1 });
  assert.deepEqual(mem.spent("a").items, { sand: { count: 80, spent: 10 } }); assert.equal(mem.spent("a").spent, 502);
});
