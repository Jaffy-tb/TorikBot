// A crew on its own with a server that has a /shop: real bots, made-up shop, a stand-in for Gathering.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), { addBenches } = require("./support/benches"), { addShop, GOODS } = require("../../shop/test/support/shop"), hand = require("../src/handmade"), shopPlugin = require("../../shop");
const RAW = /^(oak_log|cobblestone|sand|dirt|coal|raw_iron|diamond)$/;
// o: { shop: options of the made-up shop, put: settings of the build, crew: more bots, ms: how long the test may take }
async function run(o, check) {
  const t = await setup({ rtp: { at: new Vec3(-60.5, 65, 60.5), world: "overworld" }, build: ({ set }) => {
    for (let x = 20; x <= 23; x++) for (let z = 20; z <= 23; z++) set(x, 65, z, z < 22 ? "cobblestone" : "quartz_block"); set(21, 66, 22, "brewing_stand"); set(22, 66, 21, "oak_log", { axis: "y" });
  } });
  addBenches(t.w, null, { ms: 60 }); hand._test.fast(60); const dug = [], shop = addShop(t.w, { money: 0, ...o.shop });
  t.shared.gathering = { canGather: n => RAW.test(n), cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); dug.push({ ...q, world: b.game.dimension }); await t.wait(300); return { ok: true, got: t.w.give(b.username, q.item, Math.min(q.count, 128)) }; } };
  await shopPlugin.init({ ...t.ctx, bots: { ...t.ctx.bots, client: id => t.live.get(id), get: id => t.list.find(x => x.id === id) } });
  const fed = setInterval(() => { for (const x of t.live.values()) if (t.w.players.has(x.username) && !x.inventory.items().some(i => i.name === "bread")) t.w.give(x.username, "bread", 32); }, 500); fed.unref();
  try {
    const lead = t.add(); await t.enter(lead.id, new Vec3(-1.5, 65, 0.5), "the_end"); const r0 = await t.call("post", "/building/copy", {}, { bot: lead.id, corner1: "20 65 20", corner2: "23 66 23", mode: "copy", name: "Lab" }); assert.equal(r0.code, 200, r0.out.error); const bid = r0.out.result.id;
    const put = await t.call("put", "/building/builds/:bid", { bid }, { at: "3 65 -3", returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, ...o.put }); assert.equal(put.code, 200, put.out.error);
    const start = async () => { const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, count: o.crew ?? 1, homeHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error); };
    const view = async () => (await t.view()).builds.find(x => x.id === bid), done = ms => t.until(async () => (await view()).done, ms), state = async () => JSON.stringify({ bots: (await t.view()).bots.map(x => x.work), market: (await view()).market, shop: { bought: shop.bought, sold: shop.sold, paid: shop.paid, earned: shop.earned, danger: shop.danger }, logs: t.logs.slice(-25) }, null, 1);
    await check({ t, shop, dug, bid, lead, start, view, done, state });
  } finally { clearInterval(fed); shop.close(); await shopPlugin.shutdown?.(); await t.close(); }
}
const unmet = async (t, bid) => (await t.call("get", "/building/builds/:bid/unmet", { bid })).out;
const stands = t => { for (const [x, y, z, n] of [[3, 65, -3, "cobblestone"], [3, 65, 0, "quartz_block"], [4, 66, -1, "brewing_stand"], [5, 66, -2, "oak_log"]]) assert.equal(t.w.at(x, y, z).name, n); };

test("with money: it buys what can't be gathered, in full, and once", { timeout: 280000 }, () => run({ shop: { money: 5000 }, put: { shop: true } }, async ({ t, shop, bid, start, view, done, state }) => {
  const before = (await t.call("get", "/building/builds/:bid/before", { bid })).out; assert.ok(before.shop.ready); await start(); assert.ok(await done(240000), await state()); stands(t); assert.deepEqual((await view()).held, []);
  assert.equal(shop.bought.quartz_block, 8); assert.equal(shop.bought.brewing_stand, 1, "bought twice"); assert.deepEqual(shop.danger, []); const m = (await view()).market; assert.equal(m.spent, shop.paid); assert.equal(m.notes.find(n => n.item === "quartz_block").way, "buy"); assert.match(m.notes.find(n => n.item === "quartz_block").why, /can't be gathered/);
  // On the page's list: what they had to buy, why, and all of the money.
  const u = await unmet(t, bid), q = u.bought.find(x => x.item === "quartz_block"), k = u.bought.find(x => x.item === "brewing_stand"); assert.deepEqual([q.count, q.must, k.count, k.must], [8, true, 1, true], JSON.stringify(u)); assert.match(q.why, /quartz .*Nether/); assert.match(k.why, /blaze rod .*Nether/); assert.equal(u.earlier, 0); assert.equal(u.bought.reduce((n, x) => n + x.cost, 0), shop.paid); assert.deepEqual(u.missing, []);
  assert.ok(!t.said.some(s => /-?\d+\.?\d* -?\d+\.?\d* -?\d+/.test(s)), "coordinates in the chat");
}));
test("only what they can't get themselves: no stone, no logs, no helper blocks and no diamonds, though the shop has them for next to nothing", { timeout: 280000 }, () => run({ shop: { money: 9000, goods: { ...GOODS, Cheap: { cobblestone: [0.01, null], oak_log: [0.01, null], dirt: [0.01, null], oak_planks: [0.01, null], diamond: [0.01, null], coal: [0.01, null], cobbled_deepslate: [0.01, null] } } }, put: { shop: true, shopOnly: true, shopStart: true } }, async ({ t, shop, dug, start, done, state }) => {
  await start(); assert.ok(await done(240000), await state()); stands(t); assert.ok(shop.bought.quartz_block === 8 || shop.bought.quartz >= 32, await state()); for (const n of Object.keys(shop.bought)) assert.match(n, /quartz|brewing|blaze/, await state()); assert.ok(dug.length);
}));
test("without money: it gathers something that sells, sells that and buys", { timeout: 280000 }, () => run({ shop: { money: 0 }, put: { shop: true } }, async ({ t, shop, dug, start, view, done, state }) => {
  await start(); assert.ok(await done(240000), await state()); stands(t); assert.ok(shop.earned >= 246, await state()); assert.equal(shop.bought.quartz_block, 8); assert.equal(shop.bought.brewing_stand, 1); assert.ok(dug.every(d => d.world === "overworld"));
  for (const n of Object.keys(shop.sold)) assert.ok(!/pickaxe|axe$|shovel|sword|bread/.test(n), `sold ${n}`); assert.equal((await view()).market.earned, shop.earned);
}));
test("gear first: diamonds that cost less than the time to dig them come from the shop, each bot its own", { timeout: 280000 }, () => run({ shop: { money: 9000, goods: { ...GOODS, Ores: { ...GOODS.Ores, diamond: [10, 2] } } }, put: { shop: true, gear: true } }, async ({ t, shop, dug, start, state }) => {
  const kit = require("../src/kit"); await start(); assert.ok(await t.until(() => t.live.size === 2 && [...t.live.values()].every(b => !kit.missing(b).length), 240000), await state()); assert.equal(shop.bought.diamond, 70, await state()); assert.ok(!dug.some(d => d.item === "diamond")); assert.equal(shop.sold.diamond, undefined);
}));
test("a limit holds, and what is out of reach is said", { timeout: 120000 }, () => run({ shop: { money: 5000, goods: { ...GOODS, Blocks: { quartz_block: [12, null] }, Ores: { diamond: [200, null] }, "Mob Drops": { string: [5, null] } } }, put: { shop: true, shopLimit: 100 } }, async ({ t, bid, shop, start, view, done, state }) => {
  await start(); await done(60000); const m = (await view()).market; assert.ok(shop.paid <= 100, await state()); assert.equal(shop.bought.quartz_block, 8, await state()); assert.equal(shop.bought.brewing_stand, undefined); assert.equal(m.notes.find(n => n.item === "brewing_stand").way, "none"); assert.match(m.notes.find(n => n.item === "brewing_stand").why, /more than may be spent|too little money/);
  const u = await unmet(t, bid); assert.deepEqual(u.missing.map(x => [x.item, x.left, x.never, x.shop?.way]), [["brewing_stand", 1, true, "none"]], JSON.stringify(u)); assert.deepEqual(u.bought.map(x => x.item), ["quartz_block"]);
}));
for (const [limit, most] of [[700, 0], [1000, 768]]) test(`a menu that doesn't say one click buys 64, limit ${limit}`, { timeout: 120000 }, () => run({ shop: { unsaid: true, money: 9000, goods: { ...GOODS, Blocks: { quartz_block: [12, null] }, Ores: { diamond: [200, null] }, "Mob Drops": { string: [5, null] } } }, put: { shop: true, shopLimit: limit } }, async ({ t, shop, start, view, done, state }) => {
  await start(); await done(60000); const m = (await view()).market; assert.equal(shop.paid, most, await state()); assert.equal(m.spent, most); assert.deepEqual(shop.danger, []);
  if (most) {
    const v = (await t.call("get", "/shop")).out, who = v.stopped[0]; assert.ok(who && /bought 64 quartz block for 768/.test(who.why), await state()); assert.ok(v.goods.find(g => g.item === "quartz_block").most === 64);
    assert.equal((await t.call("post", "/shop/:id/allow", { id: who.id })).out.stopped.some(s => s.id === who.id), false); assert.equal(t.shared.shop.stopped(who.id), null);
  } else assert.match(m.notes.find(n => n.item === "quartz_block").why, /more than may be spent/);
}));
for (const flip of [0, 500]) test(`a page that asks how many${flip ? ", which shows the new amount for a moment only" : ""}: each thing in one purchase, in full, nobody is stopped`, { timeout: 280000 }, () => run({ shop: { unsaid: true, screen: "setter", flip, money: 20000 }, put: { shop: true } }, async ({ t, shop, start, done, state }) => {
  await start(); assert.ok(await done(240000), await state()); stands(t); assert.equal(shop.bought.quartz_block, 8, await state()); assert.equal(shop.bought.brewing_stand, 1); assert.equal(shop.confirms.reduce((a, n) => a + n, 0), Object.values(shop.bought).reduce((a, n) => a + n, 0)); assert.ok(shop.confirms.includes(8), await state());
  assert.deepEqual(shop.danger, []); assert.equal(t.shared.shop.stopped(1) || t.shared.shop.stopped(2), null);
}));
test("Combat takes a bot right after every purchase: each thing is bought once", { timeout: 280000 }, () => run({ shop: { unsaid: true, screen: "setter", slow: 300, money: 20000 }, put: { shop: true } }, async ({ t, shop, start, view, done, state }) => {
  let seen = 0, holds = 0; const eye = setInterval(() => { if (shop.paid <= seen) return; seen = shop.paid; for (const b of t.live.values()) if (t.shared.shop.busy(1) || t.shared.shop.busy(2)) { let go; holds++; b.torikHold = new Promise(r => { go = r; }); setTimeout(() => { b.torikHold = null; go(); }, 2500); } }, 5);
  try { await start(); assert.ok(await done(240000), await state()); stands(t); assert.ok(holds > 1); assert.equal(shop.bought.quartz_block, 8, await state()); assert.equal(shop.bought.brewing_stand, 1); assert.equal((await view()).market.spent, shop.paid); assert.equal(t.shared.shop.stopped(1) || t.shared.shop.stopped(2), null); } finally { clearInterval(eye); }
}));
test("switched off, which is how it starts: nobody opens the shop", { timeout: 90000 }, () => run({ shop: { money: 5000 } }, async ({ t, shop, bid, start, view, done }) => {
  assert.equal((await view()).market.on, false); assert.ok((await t.call("get", "/building/builds/:bid/before", { bid })).out.uses.you.some(x => x.item === "quartz_block")); await start(); await done(45000); assert.ok(!t.said.some(s => /\/(shop|sell|bal|money|worth|buy)/i.test(s))); assert.equal(shop.opened, 0); assert.equal(shop.paid, 0);
  const u = await unmet(t, bid); assert.equal(u.shop, false); assert.deepEqual(u.missing.map(x => [x.item, x.left, x.never, x.shop]).sort(), [["brewing_stand", 1, true, null], ["quartz_block", 8, true, null]], JSON.stringify(u)); assert.match(u.missing.find(x => x.item === "quartz_block").why, /only found in the Nether/); assert.deepEqual(u.bought, []);
}));
for (const style of ["none", "place", "broken"]) test(`a server whose /shop is "${style}": it goes on as without one`, { timeout: 150000 }, () => run({ shop: { style, money: 5000 }, put: { shop: true } }, async ({ t, shop, start, view, state }) => {
  await start(); assert.ok(await t.until(() => t.w.at(3, 65, -3).name === "cobblestone", 100000), await state()); await t.wait(5000); assert.ok(t.said.filter(s => /\/shop/.test(s)).length <= 2, "it kept trying"); assert.equal(shop.paid, 0); assert.ok((await view()).market.why || style === "none", await state());
}));
test("a build that uses storage: only what storage and nobody else has comes from the shop", { timeout: 200000 }, async () => {
  const chest = { x: 14, y: 65, z: 14 }, t = await setup({ chest, stockOf: n => /quartz|brewing|blaze/.test(n) ? 0 : 100000, build: ({ set }) => { set(14, 65, 14, "chest"); for (let x = 20; x <= 23; x++) for (let z = 20; z <= 23; z++) set(x, 65, z, z < 22 ? "cobblestone" : "quartz_block"); } }), shop = addShop(t.w, { money: 5000 });
  await shopPlugin.init({ ...t.ctx, bots: { ...t.ctx.bots, client: id => t.live.get(id), get: id => t.list.find(x => x.id === id) } });
  try {
    const lead = t.add(); await t.enter(lead.id, new Vec3(-1.5, 65, 0.5)); const r0 = await t.call("post", "/building/copy", {}, { bot: lead.id, corner1: "20 65 20", corner2: "23 65 23", mode: "copy", name: "Floor" }); assert.equal(r0.code, 200, r0.out.error); const bid = r0.out.result.id;
    const put = await t.call("put", "/building/builds/:bid", { bid }, { at: "3 65 -3", returnWaitSeconds: 0, walkMax: 200, shop: true }); assert.equal(put.code, 200, put.out.error); const s = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [lead.id], agreed: true }); assert.equal(s.code, 200, s.out.error);
    const why = async () => (await t.view()).builds.find(x => x.id === bid).market.why; assert.ok(await t.until(async () => /Nobody has read the shop/.test(await why()), 60000), "it doesn't say what to do"); assert.equal(shop.opened, 0); await t.shared.shop.look(lead.id);
    assert.ok(await t.until(async () => (await t.view()).builds.find(x => x.id === bid).done, 150000), JSON.stringify((await t.view()).bots.map(x => x.work)) + JSON.stringify(shop.bought) + t.logs.slice(-12).join("\n")); assert.deepEqual(shop.bought, { quartz_block: 8 });
  } finally { shop.close(); await shopPlugin.shutdown?.(); await t.close(); }
});
test("what the base's own field grows is neither bought nor looked for", { timeout: 280000 }, () => run({ shop: { money: 5000 }, put: { shop: true } }, async ({ t, shop, dug, bid, start, view, done, state }) => {
  const asked = []; t.shared.farming = { grows: b => { asked.push(b); return ["quartz_block"]; } }; await start(); assert.ok(await t.until(async () => (await t.view()).bots.some(x => /own field|crop farm here grows the quartz block/.test(JSON.stringify(x.work))), 150000), await state());
  assert.equal(shop.bought.quartz_block, undefined); assert.equal(shop.bought.brewing_stand, 1); assert.ok(!dug.some(d => /quartz/.test(d.item))); assert.ok(asked.every(b => b === bid)); assert.equal((await view()).done, false);
  t.shared.farming.grows = () => []; assert.ok(await done(100000), await state()); if (process.env.SHOW) console.log(t.logs.filter(l => /bought|quartz/.test(JSON.stringify(l)))); assert.ok(shop.bought.quartz_block >= 8);
}));
