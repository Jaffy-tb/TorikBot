// Spare diamond gear of a crew: into the base's storage, not over the edge.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3"), { setup } = require("./support/crew"), SITE = new Vec3(0.5, 65, 0.5);

const KIT = ["pickaxe", "sword", "axe", "shovel", "hoe", "helmet", "chestplate", "leggings", "boots"].map(k => `diamond_${k}`);
for (const full of [false, true]) test(`a bot puts the diamond gear it has twice into the crew's storage${full ? ", also when its bag is full" : ""}, and another that lost its own takes it from there`, { timeout: 200000 }, async () => {
  const lib = globalThis.TorikBotLib || require("./support/build").lib, C = lib.trade.chests, I = lib.trade.inventory, box = new Map(), thrown = []; let t = null;
  const own = { stock: n => box.get(n) || 0, sources: n => box.get(n) ? [{ count: box.get(n), chest: { id: 1, x: 0, y: 65, z: 0 } }] : [], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  t = await setup({ others: { storages: { of: () => own }, gathering: { canGather: () => true, cancelCollect() {}, collect: async () => ({ ok: false, message: "nothing here" }) } } });
  const take = C.takeFromNetwork, use = C.useChest, into = I.putIntoChest;
  C.takeFromNetwork = async (bot, q) => { const got = t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); box.set(q.item, (box.get(q.item) || 0) - got); await t.wait(100); return { got, problems: [] }; };
  C.useChest = async (bot, p, x, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(100); return n; };
  try {
    const bots = [t.add(), t.add()]; for (const [k, b] of bots.entries()) {
      await t.enter(b.id, SITE.offset(k, 0, 0), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; const toss = t.live.get(b.id).tossStack; t.live.get(b.id).tossStack = i => { thrown.push(i.name); return toss.call(t.live.get(b.id), i); };
      for (const n of KIT.filter(n => !k || n !== "diamond_leggings")) t.w.give(b.username, n, 1); t.w.give(b.username, "bread", 32);
    }
    const me = bots[0]; for (const n of ["diamond_leggings", "diamond_leggings", "diamond_sword"]) t.w.give(me.username, n, 1); if (full) for (let k = 0; k < 40; k++) t.w.give(me.username, "granite", 64);
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: true }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const gear = id => { const b = t.live.get(id), m = {}; for (const i of [...b.inventory.items(), ...[5, 6, 7, 8].map(s => b.inventory.slots[s]).filter(Boolean)]) if (/^diamond_/.test(i.name)) m[i.name] = (m[i.name] || 0) + 1; return m; }, set = Object.fromEntries(KIT.map(n => [n, 1]));
    const same = (a, b) => KIT.every(n => (a[n] || 0) === b[n]), why = async () => JSON.stringify({ a: gear(1), b: gear(2), box: [...box], thrown, bots: (await t.view()).bots.map(x => x.work), logs: t.logs.slice(-15) }, null, 1);
    assert.ok(await t.until(() => same(gear(1), set) && same(gear(2), set) && box.get("diamond_leggings") === 1 && box.get("diamond_sword") === 1, 150000), await why());
    assert.ok(!thrown.some(n => /^diamond_/.test(n)), await why()); assert.ok(t.logs.some(l => /put spare gear into the crew's storage/.test(l)), await why());
  } finally { C.takeFromNetwork = take; C.useChest = use; I.putIntoChest = into; await t.close(); }
});
