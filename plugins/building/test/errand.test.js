// What a base's crew gets for something else than the build: the diamonds for the kit (Base kit). Real bots, a small server.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), planner = require("../src/planner"), { spotsOf, blocksXp } = require("../src/spots");
const SITE = new Vec3(-1.5, 65, 0.5);

test("one bot gets what the kit lacks and puts it into the crew's storage, also when the base is finished, and only once", { timeout: 300000 }, async () => {
  const { addBenches } = require("./support/benches"), hand = require("../src/handmade"), mined = [], C = globalThis.TorikBotLib?.trade.chests || require("../src/core-lib")("trade").chests, I = require("../src/core-lib")("trade").inventory, box = new Map(), wish = new Map([["diamond", 35], ["stick", 8]]); let t = null, asked = 0;
  const own = { stock: n => box.get(n) || 0, sources: n => [{ count: box.get(n) || 0, chest: { id: 1, x: 0, y: 65, z: 0 } }], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  t = await setup({ others: { baseKit: { wants: () => { asked++; return [...wish].map(([item, n]) => ({ item, count: n - (box.get(item) || 0) })).filter(x => x.count > 0); } }, storages: { of: () => own }, gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { const b = t.live.get(id); mined.push({ id, item: q.item, count: q.count, world: b.game.dimension }); await t.wait(500); return { ok: true, got: t.w.give(b.username, q.item, q.count) }; } } } });
  require("../index")._handmade(hand); const use = C.useChest, into = I.putIntoChest;
  C.useChest = async (bot, p, o, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(200); return n; };
  try {
    addBenches(t.w, null, { ms: 30 }); hand._test.fast(30); const bots = [t.add(), t.add(), t.add()];
    for (const [k, b] of bots.entries()) { await t.enter(b.id, SITE.offset(k % 2, 0, k > 1 ? 1 : 0), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; for (const [n, c] of [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["cobblestone", 128], ["bread", 32]]) t.w.give(b.username, n, c); }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
    const view = async () => (await t.view()).builds.find(x => x.id === bid), b = await view(), bp = planner.build(b.plan, t.w.registry), o = { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z };
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i); t.w.set(p.x + o.x, p.y + o.y, p.z + o.z, w.name, w.props); }
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2, 3], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    const full = () => [...wish].every(([n, c]) => (box.get(n) || 0) >= c), why = async () => `${JSON.stringify([...box])} ${JSON.stringify(mined)} ${JSON.stringify((await t.view()).bots.map(x => x.work))}\n${t.logs.slice(-12).join("\n")}`;
    assert.ok(await t.until(async () => full() && (await view()).done, 90000), await why());
    assert.equal(box.get("diamond"), 35); assert.ok(box.get("stick") >= 8 && box.get("stick") < 16, String(box.get("stick"))); assert.equal(new Set(mined.filter(m => m.item === "diamond").map(m => m.id)).size, 1, await why()); assert.ok(mined.every(m => m.world === "overworld"));
    // Finished and everybody let go: a wish that comes later gets one bot of the crew back to work, and the others stay known.
    const crew = () => t.ctx && t.shared.building.crew(bid).bots; assert.deepEqual(crew(), []); mined.length = 0; wish.set("diamond", 40); assert.ok(asked);
    t.tick?.(60000); assert.ok(await t.until(async () => box.get("diamond") === 40 && (await view()).done, 90000), await why()); assert.equal(mined.reduce((n, m) => n + (m.item === "diamond" ? m.count : 0), 0), 5);
    // Saved by a version that only noted who was building at the very end, and that one has other work now: somebody else who lives there goes, and all are known again.
    const saved = () => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value), v = saved(); assert.deepEqual([...v.list[0].crew].sort(), [1, 2, 3]); v.list[0].crew = [1]; t.db.prepare("UPDATE settings SET value=? WHERE key='building_builds'").run(JSON.stringify(v)); t.rewrote("building_builds"); t.shared.jobs.hall = { label: "Librarian hall", has: id => id === 1 };
    mined.length = 0; wish.set("diamond", 43); t.tick?.(60000); assert.ok(await t.until(async () => box.get("diamond") === 43 && (await view()).done, 90000), await why()); assert.ok(mined.length && !mined.some(m => m.id === 1)); assert.deepEqual([...saved().list[0].crew].sort(), [1, 2, 3]); assert.equal((t.db.prepare("SELECT value FROM settings WHERE key LIKE 'building%builds%'").get()?.value || "").includes('"away":null'), true);
  } finally { C.useChest = use; I.putIntoChest = into; await t.close(); }
});

test("what is wanted for something else is made from what lies in the crew's storage first, also while the build goes on", { timeout: 300000 }, async () => {
  const { addBenches } = require("./support/benches"), hand = require("../src/handmade"), mined = [], C = require("../src/core-lib")("trade").chests, I = require("../src/core-lib")("trade").inventory; let t;
  const box = new Map([["iron_ingot", 14], ["stick", 3], ["redstone", 6]]), wish = new Map([["rail", 32], ["redstone_block", 1]]);
  const own = { stock: n => box.get(n) || 0, sources: n => [{ count: box.get(n) || 0, chest: { id: 1, x: 0, y: 65, z: 0 } }], refresh: async () => {}, dropoffChest: () => ({ x: 0, y: 65, z: 0 }) };
  t = await setup({ others: { villagerRail: { wants: () => [...wish].map(([item, n]) => ({ item, count: n - (box.get(item) || 0) })).filter(x => x.count > 0) }, storages: { of: () => own }, gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { mined.push(q.item); await t.wait(500); return { ok: true, got: t.w.give(t.live.get(id).username, q.item, q.count) }; } } } });
  require("../index")._handmade(hand); const use = C.useChest, into = I.putIntoChest, take = C.takeFromNetwork;
  C.useChest = async (bot, p, o, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(200); return n; };
  C.takeFromNetwork = async (bot, q) => { const n = Math.min(q.need, box.get(q.item) || 0); if (n) { box.set(q.item, box.get(q.item) - n); t.w.give(bot.username, q.item, n); } await t.wait(100); return { got: n, problems: [] }; };
  try {
    addBenches(t.w, null, { ms: 30 }); hand._test.fast(30); const bots = [t.add(), t.add(), t.add()];
    for (const [k, b] of bots.entries()) { await t.enter(b.id, SITE.offset(k % 2, 0, k > 1 ? 1 : 0), "the_end"); t.homes[b.name] = { at: t.live.get(b.id).entity.position.clone(), world: "the_end" }; for (const [n, c] of [["diamond_pickaxe", 1], ["diamond_shovel", 1], ["diamond_axe", 1], ["cobblestone", 128], ["bread", 32]]) t.w.give(b.username, n, c); }
    const r0 = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { floors: 0, rooms: [{ type: "workshop", options: {} }], site: "ground" } }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false }); await t.call("post", "/building/builds/:bid/here", { bid }, { bot: 1 });
    const b = (await t.view()).builds.find(x => x.id === bid), bp = planner.build(b.plan, t.w.registry), o = { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z }, gap = [...bp.blocks()].filter(([, w]) => w.name === "cobbled_deepslate" || w.name === "cobblestone").slice(-3).map(([i]) => i);
    for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i] && !gap.includes(i)) { const w = bp.palette[bp.cells[i]], p = bp.xyz(i); t.w.set(p.x + o.x, p.y + o.y, p.z + o.z, w.name, w.props); }
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2, 3], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    assert.ok(await t.until(async () => [...wish].every(([n, c]) => (box.get(n) || 0) >= c), 120000), `${JSON.stringify([...box])} ${mined}\n${t.logs.slice(-12).join("\n")}`);
    assert.ok(!mined.some(n => /iron/.test(n)), `iron for the rails lay in the storage already, and yet: ${mined}`); assert.ok(mined.includes("redstone")); assert.ok(box.get("iron_ingot") <= 2);
  } finally { C.useChest = use; I.putIntoChest = into; C.takeFromNetwork = take; await t.close(); }
});

test("rooms say where their anvils are and where a bot stands to hit what comes down, whichever way the base is turned", () => {
  const reg = require("prismarine-registry")("26.1"), plan = planner.validate({ rooms: [{ type: "anvil", options: {} }, { type: "enchanting", options: {} }, { type: "endgrinder", options: {} }], site: "end" }, planner.DEFAULTS, reg), bp0 = planner.build(plan, reg);
  for (const turn of [0, 1, 2, 3]) {
    const bp = bp0.rotated(turn), seen = [];
    bp.areas.forEach((a, k) => { const cells = []; for (const [i, w] of bp.blocks()) { const p = bp.xyz(i); if (p.x >= a.box.x1 && p.x <= a.box.x2 && p.y >= a.box.y1 && p.y <= a.box.y2 && p.z >= a.box.z1 && p.z <= a.box.z2) cells.push([p.x, p.y, p.z, w]); } seen.push([a.kind, spotsOf({ type: a.kind, box: a.box, door: bp.doors[k] }, cells)]); });
    const by = Object.fromEntries(seen); assert.equal(by.anvil.anvils.length, 5); assert.equal(by.enchanting.anvils.length, 1); const { stand, shaft } = by.endgrinder, name = (p, dy = 0) => bp.get(p.x, p.y + dy, p.z)?.name;
    assert.ok(/air/.test(name(stand)) && /air/.test(name(stand, 1)), `${turn}: ${name(stand)}`); assert.ok(!/air/.test(name(stand, 2)), "under the low ceiling"); assert.match(name(shaft), /_slab$/); assert.ok(/air/.test(name(shaft, 1)) && /air/.test(name(shaft, 6)), "in the shaft");
    assert.equal(Math.abs(stand.x - shaft.x) + Math.abs(stand.z - shaft.z), 2);
    const k = bp.areas.findIndex(a => a.kind === "endgrinder"), room = { type: "endgrinder", box: bp.areas[k].box, door: bp.doors[k] }, at = (p, dy = 0) => [p.x, p.y + dy, p.z], b = room.box;
    for (const p of [at(stand), at(shaft, 1), at(shaft, 20)]) assert.ok(blocksXp(room, [p]), `${turn}: ${p}`);
    assert.ok(!blocksXp(room, [[b.x1 + 2, b.y2 - 1, b.z1 + 2], [b.x2 - 2, b.y2 - 2, b.z2 - 3], at(stand, 8)]), "up on the pad, or above the way in"); assert.ok(!blocksXp({ ...room, type: "anvil" }, [at(stand)]));
  }
});
