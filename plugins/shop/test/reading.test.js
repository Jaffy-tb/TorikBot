// Reading a whole shop: long lists, servers that want a pause, and readings that are cut off or stopped.
const test = require("node:test"), assert = require("node:assert/strict"), { setup, run, go, P } = require("./support/run");
// Nine pages in one category, more than one in the others.
const names = ["stone", "glass", "sand", "quartz_block", "netherrack", "oak_log", "birch_log", "spruce_log", "andesite", "diorite", "granite", "tuff", "calcite", "clay", "mud", "bricks", "gravel", "dirt"], BIG = { Blocks: Object.fromEntries(names.map((n, i) => [n, [i + 2, 1]])), Ores: { coal: [8, 2], iron_ingot: [20, 8], diamond: [200, 50] }, "Mob Drops": { leather: [15, 4], string: [5, 1], bone: [3, 1] }, Food: { bread: [3, 1] } };
const gaps = l => l.slice(1).map((x, i) => x - l[i]);
run("a long list and a server that slows /shop down: all of it is read, with the menu's own way back", { goods: BIG, perPage: 2, prevFirst: true, cool: { ms: 1000, ask: 1 } }, async t => {
  const l = await t.s.look(1); assert.equal(l.ok, true, l.why); assert.equal(l.partial, false); assert.equal(t.s.items("buy").length, names.length + 7); assert.equal(t.shop.asked.length, 1, "it asked for the shop again"); assert.equal(t.s.price("dirt").buyEach, 19); assert.equal((await t.s.buy(1, "dirt", 1, { purpose: P })).got, 1);
});
run("no way back in the menu: at least 2 seconds between two /shop", { goods: BIG, perPage: 9, noBack: true, cool: { ms: 1700, ask: 1 } }, async t => {
  assert.equal((await t.s.look(1)).partial, false); assert.ok(t.shop.asked.length >= 4); assert.ok(Math.min(...gaps(t.shop.asked)) >= 1800, gaps(t.shop.asked).join()); assert.equal(t.s.items("buy").length, names.length + 7);
});
run("it waits as long as the server asks, and tries again", { goods: { Food: { bread: [3, 1] }, Ores: { coal: [8, 2] } }, noBack: true, cool: { ms: 4500, ask: 4 } }, async t => {
  const l = await t.s.look(1); assert.equal(l.ok, true, l.why); assert.equal(l.partial, false); assert.deepEqual(t.s.items("buy").sort(), ["bread", "coal"]); assert.ok(t.shop.asked.length <= 5); assert.ok(gaps(t.shop.asked).some(g => g >= 5000));
});
run("cut off in the middle: what it has read counts, and the next reading goes on from there", { goods: BIG, perPage: 9, noBack: true, cool: { ms: 3600000, ask: 900 } }, async t => {
  const l = await t.s.look(1); assert.equal(l.partial, true); assert.equal(l.code, "later"); assert.equal(l.ok, true); assert.ok(t.s.price("stone").buyEach === 2 && t.s.price("dirt").buyEach === 19); assert.equal(t.s.price("bread").sells, null); assert.equal((await t.s.buy(1, "bread", 1, { purpose: P })).code, "later");
  const asked = t.shop.asked.length; assert.equal((await t.s.look(1)).partial, true); assert.equal(t.shop.asked.length, asked, "it didn't wait"); t.shop.options.cool = null; t.shop.clicks.length = 0; t.mem.mine().part.again = 0;
  const r = await t.s.look(1); assert.equal(r.ok, true, r.why); assert.equal(r.partial, false); assert.equal(t.s.price("bread").buyEach, 3); assert.equal(t.s.items("buy").length, names.length + 7); assert.ok(!t.shop.clicks.some(c => /Blocks/.test(c[1])), "it read the same pages again"); assert.equal(t.s.price("emerald").sells, false);
});
run("stopped by its owner in the middle: kept too", { goods: BIG, perPage: 2 }, async t => {
  let n = 0; await assert.rejects(t.s.look(1, { force: true, check: () => { if (t.s.busy(1) && ++n > 60) throw Object.assign(new Error("busy with Crafting"), { code: "job" }); } }), /Crafting/); assert.equal(t.s.state().partial, true); assert.ok(t.s.state().goods > 0); assert.equal(t.bot.currentWindow, null); const some = t.s.state().goods;
  t.mem.mine().part.again = 0; assert.equal((await t.s.look(1)).partial, false); assert.ok(t.s.state().goods > some);
});
// Wherever in a click the stop comes, no page of the shop stays open.
for (const late of [0, 250]) run(`stopped at any moment, ${late} ms behind: no page of the shop is left open`, { goods: BIG, perPage: 2, late }, async t => {
  for (let k = 0; k < 6; k++) {
    let stop = false; const c = t.shop.clicks.length, r = t.s.look(1, { force: true, check: () => { if (stop) throw Object.assign(new Error("a job began"), { code: "job" }); } }); r.catch(() => {});
    for (let i = 0; i < 300 && t.shop.clicks.length < c + 1; i++) await new Promise(x => setTimeout(x, 20)); await new Promise(x => setTimeout(x, k * 60)); stop = true; await assert.rejects(r, /a job began/); await new Promise(x => setTimeout(x, 400)); assert.equal(t.bot.currentWindow, null, `left open, ${k * 60} ms after the click`);
  }
});
go("readings");
test("a reading by hand: not while the bot has something in hand, and it stops when a job begins", async () => {
  const t = await setup({ goods: BIG, perPage: 2 }), plugin = require("../index"), routes = {}, put = k => (p, fn) => { routes[`${k} ${p}`] = fn; }, notes = [], shared = globalThis.TorikBotShared ||= {}; let crafting = true;
  plugin.init({ db: t.db, log() {}, http: { get: put("get"), post: put("post"), put: put("put") }, bots: { list: () => [{ id: 1, name: "a" }], onConnect: fn => fn(t.bot, { id: 1 }), notify: (id, x) => notes.push(x) } });
  const call = async (r, body = {}) => { let code = 200, out; await routes[r]({ body, params: { id: "1" } }, { status(c) { code = c; return this; }, json(v) { out = v; } }); return { code, out }; }, until = async f => { for (let i = 0; i < 400 && !f(); i++) await new Promise(r => setTimeout(r, 50)); assert.ok(f()); };
  try {
    shared.jobs = { crafting: { label: "Crafting", has: () => true, requestTrip: () => crafting } }; shared.crafting = { busyOn: () => crafting };
    const no = await call("post /shop/:id/read"); assert.equal(no.code, 409); assert.match(no.out.error, /busy with Crafting/); assert.equal((await call("post /shop/:id/buy", { item: "stone", maxCost: 9 })).code, 409); assert.equal(t.shop.asked, undefined);
    crafting = false; assert.equal((await call("post /shop/:id/read")).code, 200); await until(() => t.shop.clicks.length > 5); crafting = true; await until(() => notes.length); assert.match(notes[0], /Crafting/); assert.equal(t.bot.currentWindow, null); const st = (await call("get /shop")).out.state; assert.equal(st.partial, true); assert.ok(st.goods > 0);
    crafting = false; assert.equal((await call("post /shop/:id/read")).code, 200); await until(() => notes.length > 1); assert.match(notes[1], /read 25 things$/); assert.equal((await call("get /shop")).out.state.partial, false);
  } finally { plugin.shutdown(); delete shared.jobs; delete shared.crafting; await t.close(); }
});
