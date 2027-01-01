// Trips that can't bring what they were meant to: parts nobody can find, and a thing that takes far too long.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3"), { setup } = require("./support/crew"), { addBenches } = require("./support/benches"), hand = require("../src/handmade"), planner = require("../src/planner"), { LIMITS } = require("../src/alone"), SITE = new Vec3(-1.5, 65, 0.5);

// A room that stands but for the blocks that `open` names, one or two bots, and a storage that takes everything.
async function crew(o, check) {
  const lib = globalThis.TorikBotLib || require("./support/build").lib, C = lib.trade.chests, I = lib.trade.inventory, box = new Map(), asked = []; let t = null;
  const own = { stock: n => box.get(n) || 0, sources: n => box.get(n) ? [{ count: box.get(n), chest: { id: 1, x: 0, y: 65, z: 0 } }] : [], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  t = await setup({ others: { storages: { of: () => own }, gathering: { canGather: n => !/quartz/.test(n), cancelCollect() {}, collect: async (id, q) => { asked.push({ ...q, at: Date.now() }); return o.collect(t, t.live.get(id), q); } } } }); require("../index")._handmade(hand); addBenches(t.w, null, { ms: 30 }); hand._test.fast(30);
  const take = C.takeFromNetwork, use = C.useChest, into = I.putIntoChest;
  C.takeFromNetwork = async (bot, q) => { const got = t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); box.set(q.item, (box.get(q.item) || 0) - got); await t.wait(100); return { got, problems: [] }; };
  C.useChest = async (bot, p, x, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(100); return n; };
  try {
    const bots = [t.add(), t.add()]; for (const [k, b] of bots.entries()) { await t.enter(b.id, SITE.offset(k, 0, 0), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; for (const [n, c] of [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["diamond_sword", 1], ["cobbled_deepslate", 64], ["bread", 32], ...(k ? [] : o.has || [])]) t.w.give(b.username, n, c); }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: o.room, options: {} }], site: "ground" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
    const view = async () => (await t.view()).builds.find(x => x.id === bid), b = await view(), bp = planner.build(b.plan, t.w.registry), org = { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }, left = [];
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i); if (o.open.test(w.name)) left.push([p.x + org.x, p.y + org.y, p.z + org.z, w.name]); else t.w.set(p.x + org.x, p.y + org.y, p.z + org.z, w.name, w.props); }
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const stand = n => left.filter(p => p[3] === n && t.w.at(p[0], p[1], p[2])?.name === n).length;
    await check({ t, box, asked, stand, left, view, why: async () => JSON.stringify({ asked: asked.map(q => `${q.item} ${q.count} ${q.timeoutMs}`), box: [...box], left: left.length, observers: stand("observer"), bots: (await t.view()).bots.map(x => x.work), logs: t.logs.slice(-25) }, null, 1) });
  } finally { C.takeFromNetwork = take; C.useChest = use; I.putIntoChest = into; await t.close(); }
}

test("with a few quartz in its bag a bot gets the rest for that many observers, not for all of them", { timeout: 200000 }, () => crew({ room: "pumpkin", open: /^observer$/, has: [["quartz", 4]], collect: async (t, bot, q) => { await t.wait(200); t.w.give(bot.username, q.item, q.count); return { ok: true, got: q.count }; } }, async ({ t, asked, stand, why }) => {
  assert.ok(await t.until(() => stand("observer") === 4, 150000), await why()); const sum = n => asked.filter(q => q.item === n).reduce((a, q) => a + q.count, 0); assert.ok(sum("redstone") <= 16, await why());
  asked.length = 0; await t.wait(8000); assert.ok(!asked.some(q => /redstone|quartz|observer/.test(q.item)), await why());
}));

test("a trip on which something comes in far too slowly ends, brings home what there is, and what it didn't get round to stays open", { timeout: 200000 }, async () => {
  const had = LIMITS.trip; LIMITS.trip = 40000; const slow = async (t, bot, q) => { const end = Date.now() + q.timeoutMs; let got = 0; if (!/deepslate/.test(q.item)) { t.w.give(bot.username, q.item, q.count); return { ok: true, got: q.count }; } while (Date.now() < end && got < q.count) { await t.wait(2000); t.w.give(bot.username, q.item, 1); got++; } return { ok: got >= q.count, got, message: "poor places" }; };
  try { await crew({ room: "bedroom", open: /deepslate/, collect: slow }, async ({ t, asked, why }) => {
    assert.ok(await t.until(() => t.logs.some(l => /has been out long enough/.test(l)), 90000), await why()); const n = asked.length;
    assert.ok(await t.until(() => asked.slice(n).some(q => /deepslate/.test(q.item)) || asked.filter(q => /deepslate/.test(q.item)).length > 1, 60000), await why()); assert.ok(asked.every(q => q.timeoutMs <= 40000), await why());
  }); } finally { LIMITS.trip = had; }
});
