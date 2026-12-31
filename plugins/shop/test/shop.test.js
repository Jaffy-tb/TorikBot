// The shop service with a real bot against made-up shops of different kinds: prices, buying and selling.
const test = require("node:test"), assert = require("node:assert/strict"), Database = require("better-sqlite3"), { setup, run, go, P } = require("./support/run");
for (const style of ["classic", "amount", "choices"]) run(`${style}: reads the menu, buys exactly, and pays what it says`, { style, money: 1000 }, async t => {
  const l = await t.s.look(1); assert.equal(l.ok, true, l.why); const buyable = 16; assert.equal(t.s.items("buy").length, buyable, t.s.items("buy").join()); assert.deepEqual(t.shop.danger, []);
  assert.equal(t.s.price("glass").buyEach, 4); assert.equal(t.s.price("quartz").buyEach, 6); assert.equal(t.s.price("golden_apple").sells, false); assert.equal(t.s.price("stick").sells, false); assert.equal(t.s.price("diamond").buyEach, 200); assert.equal(t.s.price("glass").lot, 1);
  if (style === "classic") assert.equal(t.s.price("iron_ingot").sellEach, 8);
  const r = await t.s.buy(1, "glass", 83, { purpose: P, maxCost: 400 }); assert.deepEqual(r, { got: 83, spent: 332, code: null, why: null }); assert.equal(t.has("glass"), 83); assert.equal(t.shop.purse("Buyer"), 668); assert.equal(t.s.spentToday(P), 332); assert.equal(await t.s.balance(1), 668);
});
run("a player who writes fake answers all the time changes nothing", { money: 100, silent: true }, async t => {
  const who = "0a1b2c3d-1111-2222-3333-444455556666", say = setInterval(() => { for (const x of ["Balance: $9,999,999", "You bought 64 stone for $1", "You sold 64 iron ingot for $9,999", "Slow down. /shop again in 9 s."]) t.bot.emit("messagestr", x, "system", {}, who); }, 30);
  try {
    assert.equal(await t.s.balance(1), 100); const r = await t.s.buy(1, "stone", 3, { purpose: P, maxCost: 50 }); assert.deepEqual([r.got, r.spent, r.code], [3, 6, null]); assert.equal(t.s.price("stone").buyEach, 2); assert.equal(await t.s.balance(1), 94); assert.equal(t.shop.asked.length <= 2, true);
    t.shop.options.lose = true; const l = await t.s.buy(1, "quartz", 1, { purpose: P }); assert.equal(l.code, "unclear"); assert.equal(l.got, 0);
  } finally { clearInterval(say); }
});
run("limits: never over maxCost, never more than it has, and nothing without a purpose", { money: 100 }, async t => {
  await assert.rejects(t.s.buy(1, "stone", 1, {}), /purpose/); const a = await t.s.buy(1, "stone", 64, { purpose: P, maxCost: 21 }); assert.equal(a.got, 10); assert.equal(a.spent, 20); assert.equal(a.code, "over-cost");
  const b = await t.s.buy(1, "iron_ingot", 10, { purpose: P }); assert.equal(b.got, 4); assert.equal(b.code, "no-money"); const c = await t.s.buy(1, "ender_chest", 1, { purpose: P }); assert.deepEqual([c.got, c.spent, c.code], [0, 0, "no-money"]); const d = await t.s.buy(1, "bedrock", 1, { purpose: P }); assert.equal(d.code, "not-sold");
});
run("goods only in lots: says so, and rounds up", { lotSize: 16, money: 1000 }, async t => { await t.s.look(1); const p = t.s.price("leather"); assert.equal(p.lot, 16); assert.equal(p.buyEach, 15); const r = await t.s.buy(1, "leather", 3, { purpose: P, maxCost: 240 }); assert.equal(r.got, 16); assert.equal(r.spent, 240); const n = await t.s.buy(1, "leather", 3, { purpose: P, maxCost: 45 }); assert.equal(n.got, 0); assert.equal(n.spent, 0); });
run("a slow server isn't asked twice", { slow: 6000, silent: true, money: 1000 }, async t => { const r = await t.s.buy(1, "quartz", 1, { purpose: P }); assert.equal(r.got, 1); await new Promise(r => setTimeout(r, 1500)); assert.equal(t.has("quartz"), 1); assert.equal(t.shop.purse("Buyer"), 994); });
run("very late goods still count, and are paid once", { slow: 14000, silent: true, money: 1000 }, async t => { const r = await t.s.buy(1, "quartz", 1, { purpose: P }); assert.equal(r.got, 1); assert.equal(r.spent, 6); assert.equal(t.shop.purse("Buyer"), 994); });
run("money gone and nothing came: unclear, and never tried again", { lose: true, money: 1000 }, async t => { const r = await t.s.buy(1, "quartz", 5, { purpose: P }); assert.equal(r.code, "unclear"); assert.equal(r.got, 0); assert.equal(r.spent, 6); assert.equal((await t.s.buy(1, "quartz", 5, { purpose: "other" })).code, "unclear"); assert.equal(t.shop.paid, 6); });
run("a price that isn't what the menu says is noticed after one", { lie: 10, money: 1000 }, async t => { const r = await t.s.buy(1, "stone", 64, { purpose: P }); assert.equal(r.got, 1); assert.equal(r.code, "price-changed"); assert.equal(r.spent, 20); assert.equal(t.s.price("stone").buyEach, 20); });
run("sells exactly what it is told to, with the hand still", { money: 0 }, async t => {
  await t.give(["bread", 11], ["diamond_sword", 1], ["iron_ingot", 100]); t.bot.setQuickBarSlot(0);
  const r = await t.s.sell(1, "iron_ingot", 70, { purpose: P }); assert.deepEqual(r, { sold: 70, earned: 560, code: null, why: null }); assert.equal(t.has("iron_ingot"), 30); assert.equal(t.has("bread"), 11); assert.equal(t.has("diamond_sword"), 1); assert.deepEqual(t.shop.sold, { iron_ingot: 70 }); assert.equal(t.shop.refused, undefined);
  assert.equal((await t.s.sell(1, "diamond_sword", 1, { purpose: P })).code, "not-bought"); assert.equal((await t.s.sell(1, "bread", 5, { purpose: P })).code, "not-bought"); assert.equal(t.has("bread"), 11); assert.equal((await t.s.sell(1, "coal", 5, { purpose: P })).code, "none");
});
run("a server that stands still never gets to sell the sword", { money: 0 }, async t => {
  await t.give(["diamond_sword", 1], ["iron_ingot", 64]); t.bot.setQuickBarSlot(0); t.shop.stallAtSale(12000);
  const r = await t.s.sell(1, "iron_ingot", 64, { purpose: P }); assert.equal(r.sold, 64, JSON.stringify(r)); assert.equal(t.has("diamond_sword"), 1); assert.deepEqual(Object.keys(t.shop.sold), ["iron_ingot"]); assert.equal(t.bot.quickBarSlot, 0);
});
run("stopped right after /sell hand on a server that stands still: the hand waits", { money: 0 }, async t => {
  await t.give(["diamond_sword", 1], ["iron_ingot", 64]); t.bot.setQuickBarSlot(0); t.shop.stallAtSale(5000);
  await assert.rejects(t.s.sell(1, "iron_ingot", 64, { purpose: P, check: () => { if (t.shop.stalled()) throw new Error("cancelled"); } }), /cancelled/); await new Promise(r => setTimeout(r, 1500));
  assert.equal(t.has("diamond_sword"), 1); assert.deepEqual(Object.keys(t.shop.sold), ["iron_ingot"]);
});
run("sells in the menu when there is no command for it", { money: 0, sellHand: false }, async t => { await t.give(["coal", 80], ["iron_ingot", 5]); await t.s.look(1); const r = await t.s.sell(1, "coal", 6, { purpose: P }); assert.equal(r.sold, 6); assert.equal(r.earned, 12); assert.equal(t.has("coal"), 74); const a = await t.s.sell(1, "coal", 74, { purpose: P }); assert.equal(a.sold, 74); assert.equal(t.has("iron_ingot"), 5); });
run("asks /worth when the menu names no selling prices", { style: "amount", worth: true }, async t => { await t.s.look(1); assert.equal(t.s.price("iron_ingot").sellEach, 8); assert.equal(t.s.price("coal").sellEach, 2); }, { askList: ["coal", "iron_ingot", "dirt"] });
for (const [style, code] of [["none", "no-shop"], ["broken", "no-shop"], ["place", "place"]]) run(`${style}: stops cleanly`, { style }, async t => { const l = await t.s.look(1); assert.equal(l.ok, false); assert.equal(l.code, code); const r = await t.s.buy(1, "stone", 1, { purpose: P }); assert.equal(r.code, code); assert.equal(t.bot.currentWindow, null); assert.equal(t.shop.opened <= 1, true); });
run("a menu that changed is read again", { money: 1000 }, async t => { await t.s.look(1); t.shop.options.goods = { Minerals: { quartz: [7, 1] }, Food: { bread: [3, 1] } }; const r = await t.s.buy(1, "quartz", 2, { purpose: P }); assert.equal(r.got, 2); assert.equal(r.spent, 14); });
run("a stopped order stops at once", { money: 1000 }, async t => { await t.s.look(1); let n = 0; await assert.rejects(t.s.buy(1, "stone", 640, { purpose: P, check: () => { if (++n > 60) throw new Error("cancelled"); } }), /cancelled/); assert.equal(t.bot.currentWindow, null); assert.equal(t.s.busy(1), false); });
run("a full inventory is said, not thrown away", { money: 100000 }, async t => { await t.give(["dirt", 35 * 64]); const r = await t.s.buy(1, "stone", 128, { purpose: P }); assert.equal(r.got, 64); assert.equal(r.code, "full"); });
run("whole amounts only, one piece a click, and page numbers that do nothing", { money: 100.4, whole: true, pagers: true, single: true, goods: { Rocks: { stone: [1.35, 0.31], dirt: [0.4, 0.1], sand: [1, 0.2], gravel: [1, 0.2], clay_ball: [2, 0.5], quartz: [6.6, 1.5] }, Other: { stone: [1.9, 0.62] } } }, async t => {
  assert.equal((await t.s.look(1)).ok, true); assert.equal(t.shop.idle, undefined, "it clicked page numbers"); assert.equal(t.s.price("stone").step, 1); assert.equal(t.s.price("quartz").buyEach, 6.6); const r = await t.s.buy(1, "stone", 5, { purpose: P }); assert.equal(r.got, 5); assert.equal(t.s.price("stone").buyEach, 1.35); assert.ok(Math.abs(r.spent - 6.75) <= 1, String(r.spent));
  const d = await t.s.buy(1, "dirt", 2, { purpose: P }); assert.equal(d.got, 2); assert.equal(t.s.price("dirt").buyEach, 0.4); await t.give(["clay_ball", 9]); const s = await t.s.sell(1, "clay_ball", 9, { purpose: P }); assert.equal(s.sold, 9); assert.equal(t.s.price("clay_ball").sellEach, 0.5);
});
run("whole amounts: money gone and nothing came is still noticed", { whole: true, lose: true, silent: true, money: 50.5 }, async t => { const r = await t.s.buy(1, "quartz", 1, { purpose: P }); assert.equal(r.code, "unclear"); assert.equal(t.shop.paid, 6); });
run("no balance command: goes by what the shop says", { balance: false, money: 1000 }, async t => { const r = await t.s.buy(1, "stone", 65, { purpose: P }); assert.equal(r.got, 65); assert.equal(r.spent, 130); assert.equal(await t.s.balance(1), null); });
go("shops");
test("an older core that can't hold the hand still: buys, and refuses to sell", async () => {
  const hands = require("../src/core-lib")("hands"), { steady, commandDone, wrongHand } = hands, t = await setup({ money: 1000 });
  try {
    delete hands.commandDone; await t.give(["iron_ingot", 10]); await t.s.look(1);
    const r = await t.s.sell(1, "iron_ingot", 10, { purpose: P }); assert.equal(r.sold, 0); assert.equal(r.code, "not-bought"); assert.match(r.why, /rc\.126/); assert.match(t.s.cannotSell(), /rc\.126/);
    assert.equal(t.has("iron_ingot"), 10); assert.equal(t.shop.purse("Buyer"), 1000); assert.equal(t.s.price("iron_ingot").sellEach, 0); assert.deepEqual(t.s.items("sell"), []);
    assert.equal((await t.s.buy(1, "glass", 2, { purpose: P })).got, 2);
  } finally { Object.assign(hands, { steady, commandDone, wrongHand }); await t.close(); }
  assert.equal(t.s.cannotSell(), null);
});
test("the plugin: page, settings, and the shared part", async () => {
  const plugin = require("../index"), db = new Database(":memory:"), routes = {}; db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"); const put = k => (p, fn) => { routes[`${k} ${p}`] = fn; };
  plugin.init({ db, log() {}, http: { get: put("get"), post: put("post"), put: put("put") }, bots: { list: () => [{ id: 1, name: "a" }], onConnect() {} } });
  const call = async (r, body = {}, params = {}) => { let code = 200, out; await routes[r]({ body, params }, { status(c) { code = c; return this; }, json(v) { out = v; } }); return { code, out }; };
  assert.equal((await call("get /shop")).out.settings.shopCommand, "/shop"); assert.equal((await call("put /shop/settings", { sellCommand: "/sell all" })).code, 400); assert.equal((await call("put /shop/settings", { shopCommand: "/shops" })).out.settings.shopCommand, "/shops"); assert.equal((await call("post /shop/:id/read", {}, { id: 1 })).code, 409);
  assert.equal(globalThis.TorikBotShared.shop.version, 1); assert.equal(globalThis.TorikBotShared.shop.price("stone").sells, null); plugin.shutdown(); assert.equal(globalThis.TorikBotShared.shop, undefined);
});
