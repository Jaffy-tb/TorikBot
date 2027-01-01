// A crop farm that starts from a few potatoes: found in a village, planted, harvested and planted again until it is full.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3"), { setup } = require("./support/crew"), planner = require("../src/planner"), starts = require("../src/starts"), { ENOUGH, START } = starts;
const { create } = require("../../farming/src/base-farms"), crops = require("../../farming/src/crops"), { addShop, GOODS } = require("../../shop/test/support/shop"), shopPlugin = require("../../shop"), SITE = new Vec3(0.5, 65, 0.5);
const { MORE, SOON_MS } = starts; starts.MORE = 6;   // as many places as with a shop: here nobody has minutes to look around

test("as many potatoes and carrots are fetched as it takes for one harvest to fill the field, and more when there are too few", () => {
  const list = [{ item: "potato", count: 320 }, { item: "carrot", count: 9 }, { item: "dirt", count: 640 }], total = n => n === "potato" ? 320 : 9, get = have => starts.trim(list, n => have[n] || 0, total).map(x => [x.item, x.count]);
  assert.deepEqual(get({}), [["potato", 128], ["carrot", 9], ["dirt", 640]]); assert.deepEqual(get({ potato: 40 })[0], ["potato", 88], "a few stand, but not enough for all the farmland"); assert.deepEqual(get({ potato: 100, carrot: 8 }), [["dirt", 640]]);
  assert.deepEqual(starts.trim(list, () => 0, () => 80)[0].count, START); assert.equal(starts.trim(list, () => 0)[0].count, START);
});
// One farm stood in full and was to fill two more, but its harvest never came, and for hours nobody went out.
test("when nothing more comes in for an hour, the crew goes out for all that is missing", () => {
  const seen = new Map(), min = 60000, at = (n, m) => starts.still(seen, "potato", n, m * min); assert.equal(at(372, 0), false); assert.equal(at(372, 59), false); assert.equal(at(372, 61), true); assert.equal(at(376, 62), false, "somebody brought a few"); assert.equal(at(300, 100), false); assert.equal(at(310, 110), false, "a harvest"); assert.equal(at(310, 171), true);
  const list = [{ item: "potato", count: 743 }], have = () => 373, total = () => 1116; assert.deepEqual(starts.trim(list, have, total), []); assert.deepEqual(starts.trim(list, have, total, () => true), list);
});
test("they are bought up to that number and no further, and not while the price is twice the lowest", () => {
  const may = o => starts.mayBuy({ total: 320, ...o }); assert.equal(may({}), 128); assert.equal(may({ bought: 32, low: 3, price: 4 }), 96); assert.equal(may({ bought: 128 }), 0); assert.equal(may({ bought: 200 }), 0);
  assert.equal(may({ bought: 32, low: 3, price: 6.1 }), 0); assert.equal(may({ bought: 32, low: 3, price: 5.9 }), 96); assert.equal(may({ bought: 32, low: 3 }), 96, "no price known: the shop looks first");
});

async function field(o, check) {
  const lib = globalThis.TorikBotLib || require("./support/build").lib, C = lib.trade.chests, I = lib.trade.inventory, box = new Map(), picked = [], shifts = []; let t = null;
  const own = { stock: n => box.get(n) || 0, sources: n => [{ count: box.get(n) || 0, chest: { id: 1, x: 0, y: 65, z: 0 } }], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  // left: the base hangs in the air, as in the End, with a small platform before its door.
  const build = ({ set }) => { if (o.left) for (let x = -14; x <= 26; x++) for (let z = -30; z <= 14; z++) if (Math.abs(x) > 2 || z < 0 || z > 3) for (let y = 40; y <= 64; y++) set(x, y, z, "air"); };
  t = await setup({ build, size: o.village === "far" ? 11 : 6, others: { storages: { of: () => own, list: () => [{ id: 1, build: 1, storageBotId: 99, helpers: [], members: [1, 2, 3] }], dumpOf: () => ({ putChests: () => [{ x: 0, y: 65, z: 0 }] }) },
    gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); if (process.env.SHOW && q.count > 32 && /potato/.test(q.item)) console.log(new Error(`${id} ${q.item} ${q.count}`).stack, t.logs.slice(-12)); picked.push({ id, ...q, at: b.entity.position.clone(), world: b.game.dimension }); await t.wait(200); const some = /potato|carrot/.test(q.item) ? Math.min(q.count, 6) : q.count; return { ok: true, got: t.w.give(b.username, q.item, some) }; } } } });
  const take = C.takeFromNetwork, use = C.useChest, into = I.putIntoChest;
  C.takeFromNetwork = async (bot, q) => { const got = t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); box.set(q.item, (box.get(q.item) || 0) - got); await t.wait(100); return { got, problems: [] }; };
  C.useChest = async (bot, p, x, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(100); return n; };
  const shop = o.shop && addShop(t.w, { money: 5000, goods: { ...GOODS, Farming: { potato: [3, 1], carrot: [3, 1] } } }); if (shop) await shopPlugin.init({ ...t.ctx, bots: { ...t.ctx.bots, client: id => t.live.get(id), get: id => t.list.find(x => x.id === id) } });
  const timers = []; try {
    if (o.village === "far") { for (let k = 0; k < 6; k++) { t.w.set(-70, 64, -152 - k, "farmland"); t.w.set(-70, 65, -152 - k, "potatoes", { age: "7" }); } t.w.set(-70, 65, -115, "bell"); }   // over 128 blocks from where the bots land, but not from its bell
    else if (o.village) for (const [at, far] of [[new Vec3(-70, 65, 60), 0], [new Vec3(-70, 65, 60), -70]]) { for (let k = 0; k < 6; k++) { t.w.set(at.x + 6, 64, at.z + far + k, "farmland"); t.w.set(at.x + 6, 65, at.z + far + k, "potatoes", { age: "7" }); } if (o.village !== "player") t.w.set(at.x + 3, 65, at.z + far + 9, "bell"); }
    const bots = [t.add(), t.add(), t.add()]; for (const [k, b] of bots.entries()) { await t.enter(b.id, SITE.offset(k % 2, 0, k > 1 ? 1 : 0), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; for (const [n, c] of [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["diamond_hoe", 1], ["cobbled_deepslate", 128], ["bread", 32]]) t.w.give(b.username, n, c); }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "crops", options: { plots: 1, crops: ["potatoes"] } }], site: "ground" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, ...o.put }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
    const b = (await t.view()).builds.find(x => x.id === bid), bp = planner.build(b.plan, t.w.registry), org = { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }, plants = [];
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i); if (w.name === "potatoes") { plants.push([p.x + org.x, p.y + org.y, p.z + org.z]); continue; } t.w.set(p.x + org.x, p.y + org.y, p.z + org.z, w.name, w.props); }
    // Helper blocks somebody left on the outside, each by itself: on a wall, high over the roof, low down at the edge.
    const left = []; if (o.left) { const [X, Y, Z] = [bp.sx, bp.sy, bp.sz]; for (const [x, y, z, n] of [[-1, Y - 2, 3, "andesite"], [4, Y + 7, 4, "cobbled_deepslate"], [X - 3, Y + 8, Z - 3, "andesite"], [X + 3, Y + 5, 6, "diorite"], [-1, 0, Z - 4, "granite"], [X, 0, 5, "cobbled_deepslate"]]) { const p = [x + org.x, y + org.y, z + org.z]; t.w.set(...p, n); left.push(p); } t.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(`building_temps_${bid}`, JSON.stringify(left)); await t.call("put", "/building/builds/:bid", { bid }, { name: "Out here" }); }
    // stand: so many of the plants stand already.
    for (const p of plants.slice(0, o.stand || 0)) t.w.set(...p, "potatoes", { age: "3" });
    const standing = () => plants.filter(p => t.w.at(...p).name === "potatoes").length;
    // Farming as it is, but for the walk along the rows: every ripe plant gives three, and is planted again from one of them.
    const farms = create({ shared: () => t.shared, live: id => t.live.get(id), finder: bot => x => bot.findBlocks(x), runner: s => ({ start: async () => { const f = s.farm(), a = crops.box(f.corner1, f.corner2); let n = 0; for (const p of plants) if (a.inside(new Vec3(...p)) && t.w.at(...p).name === "potatoes" && t.w.at(...p).props?.age === "7") { t.w.set(...p, "potatoes", { age: "0" }); n++; } shifts.push({ id: s.id, n, standing: standing() }); await t.wait(300); box.set("potato", (box.get("potato") || 0) + n * 2); s.once({ ok: true, message: `harvested ${n}` }); }, stop() {}, view: () => ({}) }), now: () => Date.now() * 60 });
    t.shared.farming = { grows: x => farms.grows(x), tends: () => o.tends !== false && farms.tends() }; timers.push(setInterval(() => farms.check(), 1000), setInterval(() => { if (o.stand && !(shop.bought.potato >= START - o.stand)) return; for (const p of plants) if (t.w.at(...p).name === "potatoes") t.w.set(...p, "potatoes", { age: "7" }); }, 5000));
    if (left.length || o.stand) await t.wait(1500);   // the bots have to know of them before they look
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2, 3], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    await check({ t, shop, bid, plants, standing, left: () => left.filter(p => !t.w.at(...p).air), picked, shifts, box, state: async () => `${standing()} of ${plants.length} stand, ${JSON.stringify({ picked: picked.map(p => `${p.id} ${p.item} ${p.count}`), shifts, box: [...box], bought: shop?.bought, bots: (await t.view()).bots.map(x => x.work), logs: t.logs.slice(-20) }, null, 1)}` });
  } finally { for (const x of timers) clearInterval(x); C.takeFromNetwork = take; C.useChest = use; I.putIntoChest = into; shop?.close(); if (shop) await shopPlugin.shutdown?.(); await t.close(); }
}
test("a few potatoes from a village fill the whole field, harvest by harvest", { timeout: 200000 }, () => field({ village: true }, async ({ t, bid, plants, standing, picked, shifts, state }) => {
  assert.ok(await t.until(() => standing() > 0, 60000), await state()); const B = t.shared.building; assert.ok(await t.until(() => B.rooms().some(r => r.type === "crops" && (r.growing || r.done)), 5000), await state());
  const food = require("../../autoeat/src/food"), bot = t.live.get(2), cfg = { cookRaw: true, starveAt: 1, goldenAt: 4, eatHealthAt: 4, foods: null }; if (standing() < plants.length) { assert.deepEqual(B.planting(bid).map(x => x.item), ["potato"]); assert.ok(bot.torikPlants().has("potato")); assert.ok(!food.allowedSet(cfg, bot).has("potato") && food.allowedSet(cfg, bot).has("bread")); }
  assert.ok(await t.until(() => standing() === plants.length && B.rooms()[0].done, 120000), await state());
  const got = picked.filter(p => p.item === "potato"), trips = got.filter((p, k) => !k || p.id !== got[k - 1].id || p.count >= got[k - 1].count);   // it finds six at a time here, so one trip asks for fewer and fewer
  assert.ok(trips.length >= 1 && trips.length <= 2 && trips.every(p => p.count >= START - 12), await state()); assert.ok(got.every(p => p.count <= START && p.world === "overworld")); assert.equal(B.planAt(bid, ...plants[0]), "potatoes"); assert.equal(B.planAt(bid, plants[0][0], plants[0][1] - 1, plants[0][2]), "farmland"); assert.ok(shifts[0].standing < plants.length, "harvested before the field was full"); assert.ok(await t.until(() => !B.planting(bid).length, 15000), await state());
}));
test("a village whose fields can't be seen from where the bot lands: it walks up to the bell and finds them", { timeout: 200000 }, () => field({ village: "far" }, async ({ t, picked, standing, state }) => {
  assert.ok(await t.until(() => standing() > 0, 150000), await state()); const p = picked.find(p => p.item === "potato"); assert.ok(p.at.z < -100, String(p.at));
}));
test("a field without a village around is somebody's own: nobody takes from it", { timeout: 200000 }, () => field({ village: "player" }, async ({ t, picked, standing, state }) => {
  assert.ok(await t.until(() => t.logs.some(l => /found no village with potatoes/.test(l)), 180000), await state()); assert.equal(picked.filter(p => p.item === "potato").length, 0); assert.equal(standing(), 0);
}));
test("allowed to, it buys the start in the shop, once, and the field grows the rest", { timeout: 200000 }, () => field({ shop: true, put: { shop: true, shopStart: true } }, async ({ t, shop, bid, plants, standing, picked, state }) => {
  const build = async () => (await t.view()).builds.find(b => b.id === bid);
  assert.ok(await t.until(() => shop.bought.potato > 0, 60000), await state()); assert.ok(await t.until(() => standing() > 0, 60000), await state());
  // Lost on the way or trampled: the shop isn't asked a second time.
  assert.equal((await build()).startBought.potato, START); assert.ok(await t.until(() => standing() === plants.length && t.shared.building.rooms()[0].done, 120000), await state());
  assert.equal(shop.bought.potato, START); assert.equal(picked.filter(p => p.item === "potato").length, 0); assert.ok(!shop.danger.length);
  await t.call("put", "/building/builds/:bid", { bid }, { shopStart: false }); assert.equal((await build()).startBought, undefined);
}));
test("a few plants stand already, but too few for all the farmland: it buys the rest of what one harvest needs", { timeout: 200000 }, () => field({ shop: true, stand: 8, put: { shop: true, shopStart: true } }, async ({ t, shop, bid, plants, standing, state }) => {
  assert.equal(standing(), 8); assert.ok(await t.until(() => shop.bought.potato === START - 8, 60000), await state());
  assert.ok(await t.until(() => standing() === plants.length && t.shared.building.rooms()[0].done, 120000), await state()); assert.equal(shop.bought.potato, START - 8); const b = (await t.view()).builds.find(b => b.id === bid); assert.deepEqual([b.startBought.potato, b.startPrice.potato], [START - 8, 3]);
}));
test("the shop may be used, but not for potatoes: they aren't bought, and as soon as they may be, they are", { timeout: 260000 }, () => field({ shop: true, village: "player", put: { shop: true } }, async ({ t, shop, bid, picked, standing, state }) => {
  assert.ok(await t.until(() => t.logs.some(l => /found no village with potatoes/.test(l)), 180000), await state()); assert.equal(shop.bought.potato, undefined); assert.equal(standing(), 0);
  // Nothing found is no reason to wait an hour once the shop is allowed (everybody waited for "the others").
  await t.call("put", "/building/builds/:bid", { bid }, { shopStart: true }); assert.ok(await t.until(() => shop.bought.potato === START, 90000), await state());
}));
test("nothing may be bought that can be found: a trip looks at more places, and soon after one without a village the next one goes", { timeout: 260000 }, async () => {
  assert.ok(MORE >= 20 && SOON_MS <= 5 * 60000); Object.assign(starts, { MORE: 3, SOON_MS: 5000 });
  try { await field({ shop: true, village: "player", put: { shop: true, shopStart: true, shopOnly: true } }, async ({ t, shop, standing, state }) => {
    const none = () => t.logs.filter(l => /found no village with potatoes/.test(l)).length; assert.ok(await t.until(() => none() > 1, 220000), await state()); assert.ok(t.said.filter(s => /\/rtp/.test(s)).length >= 5, await state()); assert.equal(shop.bought.potato, undefined); assert.equal(standing(), 0);
  }); } finally { Object.assign(starts, { MORE: 6, SOON_MS }); }
});
test("what was bought for a start counts, also when nothing came of it", { timeout: 200000 }, () => field({ shop: true, village: "player", tends: true, put: { shop: true, shopStart: true } }, async ({ t, shop, bid, box, plants, standing, state }) => {
  const thief = setInterval(() => { for (const b of t.live.values()) { const n = b.inventory.items().filter(i => i.name === "potato").reduce((s, i) => s + i.count, 0); if (n) t.w.take(b.username, "potato", n); } box.delete("potato"); for (const p of plants) if (t.w.at(...p).name === "potatoes") t.w.set(...p, "air"); }, 200);
  try { assert.ok(await t.until(() => t.logs.some(l => /found no village with potatoes/.test(l)), 180000), await state()); assert.ok(shop.bought.potato <= START, await state()); assert.equal(standing(), 0); } finally { clearInterval(thief); }
}));
test("while a crew only waits for plants, the last helper blocks on the outside come down too, each by itself, high up or not", { timeout: 200000 }, () => field({ village: "player", left: true }, async ({ t, bid, left, standing, state }) => {
  assert.ok(left().length >= 4, String(left().length)); assert.ok(await t.until(() => !left().length, 150000), `${left().join(" | ")} ${await state()}`); assert.equal(standing(), 0);
  // What it climbed on is gone again as well, and no wall stays open.
  assert.ok(await t.until(async () => { const p = (await t.view()).builds.find(b => b.id === bid).progress; return p.helpers === 0; }, 40000), await state());
}));
