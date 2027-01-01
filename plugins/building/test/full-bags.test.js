// with every slot taken, one bot killed animals for half an hour at 0 food and couldn't pick the meat up,
// and another went out with /rtp and came straight back, over and over.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { setup } = require("./support/crew"), plugin = require("../index"), HOME = new Vec3(3.5, 65, 3.5), OUT = new Vec3(-70.5, 65, 60.5);
const stub = () => plugin._handmade({ tools: () => null, raw: (reg, list) => list.map(x => ({ item: "cobblestone", count: x.count || 1 })), isRaw: n => n === "cobblestone", make: async () => { throw new Error("nothing here"); }, plan: () => ({ steps: [], raw: new Map() }) });
const fill = (t, name, list) => { for (const [n, c] of list) t.w.give(name, n, c); };
async function start(t, crew, over = {}, rooms = ["bedroom"], out = false) {   // out: the first one is in the overworld
  for (const x of crew) { const there = out && x === crew[0]; await t.enter(x.id, HOME, there ? "overworld" : "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; }
  const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: rooms.map(type => ({ type, options: {} })), site: "ground" } }), bid = r.out.result.id;
  assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end", ...over })).code, 200);
  return () => t.call("post", "/building/builds/:bid/crew", { bid }, { lead: crew[0].id, bots: crew.slice(1).map(x => x.id), count: 0, homesHere: true, agreed: true });
}
for (const near of [true, false]) test(near ? "at 0 food with every slot taken it puts planks down before it hunts, and eats" : "far from the build it does the same", { timeout: 150000 }, async () => {
  stub(); const OUT = new Vec3(near ? -70.5 : -120.5, 65, 60.5); let bar = 0, t, tell; const beef = b => b.inventory.items().filter(i => i.name === "beef").reduce((n, i) => n + i.count, 0), say = name => t.w.players.get(name).c.write("update_health", { health: 12, food: bar, foodSaturation: 0 });
  t = await setup({ size: 10, rtp: { at: OUT, world: "overworld" }, others: { autoeat: { switchOn() {}, eatNow: async b => { if (!beef(b) || bar >= 20) return null; t.w.take(b.username, "beef", 1); bar = Math.min(20, bar + 3); say(b.username); await t.wait(100); return "beef"; } }, gathering: { canGather: () => true, cancelCollect() {}, collect: async () => { await t.wait(1000); return { ok: false, got: 0, message: "" }; } } } });
  try {
    const lead = t.add(), mate = t.add(), go = await start(t, [lead, mate], {}, ["storage", "furnace", "workshop", "bedroom", "anvil", "breeder"], true), bot = t.live.get(lead.id);
    fill(t, lead.name, [["diamond_pickaxe", 1], ["oak_planks", 6 * 64], ["cobbled_deepslate_slab", 12 * 64], ["cobbled_deepslate", 13 * 64], ["glass", 4 * 64]]); await t.wait(300); assert.equal(bot.inventory.emptySlotCount(), 0);
    tell = setInterval(() => say(lead.name), 500); for (let i = 0; i < 6; i++) t.w.spawnMob(lead.name, "cow", OUT.offset(5 + i, 0, i - 3), "beef", 6);
    const c = await go(); assert.equal(c.code, 200, c.out.error); await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    assert.ok(await t.until(() => bar >= 15, 100000), `${bar} ${beef(bot)} ${bot.inventory.emptySlotCount()}\n${t.logs.slice(-12).join("\n")}`);
    const n = x => bot.inventory.items().filter(i => i.name === x).reduce((s, i) => s + i.count, 0); assert.ok(n("cobbled_deepslate") >= 9 * 64 && n("cobbled_deepslate_slab") >= 9 * 64, `the rest stays with it: ${n("cobbled_deepslate")} ${n("cobbled_deepslate_slab")}`);
  } finally { clearInterval(tell); plugin._handmade(null); await t.close(); }
});
test("with a full bag it doesn't go out: it waits without a chest, and with one it puts things in first", { timeout: 290000 }, async () => {
  stub(); const box = new Map(), lib = globalThis.TorikBotLib, C = lib.trade.chests, I = lib.trade.inventory, use = C.useChest, into = I.putIntoChest; let stands = false, t; const asked = [];
  const own = { stock: n => box.get(n) || 0, sources: n => box.get(n) ? [{ count: box.get(n), chest: { id: 1, x: 3, y: 65, z: 3 } }] : [], refresh: async () => {}, dropoffChest: () => stands ? { id: 1, x: 3, y: 65, z: 3 } : null };
  t = await setup({ rtp: { at: OUT, world: "overworld" }, others: { storages: { of: () => own }, gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { asked.push(t.live.get(id).inventory.emptySlotCount()); await t.wait(1000); return { ok: false, got: 0, message: "" }; } } } });
  const takes = C.takeFromNetwork; C.takeFromNetwork = async (bot, q) => { const got = t.w.give(bot.username, q.item, Math.min(q.need, box.get(q.item) || 0)); box.set(q.item, (box.get(q.item) || 0) - got); await t.wait(150); return { got, problems: [] }; };
  C.useChest = async (bot, p, o, fn) => ({ matched: true, value: await fn({}) }); I.putIntoChest = async (bot, w, pick) => { let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(200); return n; };
  try {
    const lead = t.add(), mate = t.add(), go = await start(t, [lead, mate]), bot = t.live.get(lead.id);
    // Things for later rooms: nothing of it can be laid while there is nothing for the floor.
    fill(t, lead.name, [["diamond_pickaxe", 1], ["bread", 64], ["red_bed", 1], ["torch", 34 * 64]]); await t.wait(300); assert.equal(bot.inventory.emptySlotCount(), 0);
    const c = await go(); assert.equal(c.code, 200, c.out.error); await t.call("post", "/building/bots/:id/stop", { id: mate.id }); const out = () => t.said.filter(x => x.startsWith(lead.name) && /\/rtp/.test(x)).length;
    await t.wait(20000); assert.ok(out() === 0 || bot.inventory.emptySlotCount() >= 4, `${out()} trips with ${bot.inventory.emptySlotCount()} free\n${t.logs.slice(-12).join("\n")}`);
    if (bot.inventory.emptySlotCount() < 4) { stands = true; assert.ok(await t.until(() => bot.inventory.emptySlotCount() >= 4, 150000), t.logs.slice(-12).join("\n")); assert.ok(box.get("torch") > 0); }
    assert.ok(await t.until(() => asked.length, 90000), `it never went out\n${t.logs.slice(-12).join("\n")}`); assert.ok(asked[0] >= 4, `${asked}`);
  } finally { C.takeFromNetwork = takes; C.useChest = use; I.putIntoChest = into; plugin._handmade(null); await t.close(); }
});
// 20:28Z): the nearest drop-off chest had a block of the floor above on its lid. Every bot tried it again
// and again, none of them went to one of the other five, and the build stood still.
test("a drop-off chest that doesn't open gets one try, the next one takes the things, and the crew leaves the bad one alone", { timeout: 120000 }, async () => {
  stub(); const box = new Map(), lib = globalThis.TorikBotLib, C = lib.trade.chests, I = lib.trade.inventory, use = C.useChest, into = I.putIntoChest; let t; const tried = [], told = [];
  const list = [1, 2, 3].map(id => ({ id, x: id, y: 65, z: 3 })), own = { stock: () => 0, sources: () => [], refresh: async () => {}, dropoffChest: (b, n, { skip } = {}) => list.find(c => !skip?.has(c.id)) || null, didntOpen: c => told.push(c.id) };
  t = await setup({ rtp: { at: OUT, world: "overworld" }, others: { storages: { of: () => own }, gathering: { canGather: () => true, cancelCollect() {}, collect: async () => { await t.wait(1000); return { ok: false, got: 0, message: "" }; } } } });
  C.useChest = async (bot, p, o, fn) => { tried.push(p.id); await t.wait(200); if (p.id === 1) throw new Error("the drop-off chest didn't open"); return { matched: true, value: await fn({}) }; };
  I.putIntoChest = async (bot, w, pick) => { if (tried.at(-1) === 2) return 0; let n = 0; for (const i of bot.inventory.items().filter(pick)) { t.w.take(bot.username, i.name, i.count); box.set(i.name, (box.get(i.name) || 0) + i.count); n += i.count; } await t.wait(200); return n; };
  try {
    const lead = t.add(), mate = t.add(), go = await start(t, [lead, mate]), bots = [lead, mate].map(x => t.live.get(x.id));
    for (const x of [lead, mate]) fill(t, x.name, [["diamond_pickaxe", 1], ["bread", 64], ["red_bed", 1], ["torch", 34 * 64]]); await t.wait(300);
    const c = await go(); assert.equal(c.code, 200, c.out.error); assert.ok(await t.until(() => bots.every(b => b.inventory.emptySlotCount() >= 4), 60000), `${tried}\n${t.logs.slice(-12).join("\n")}`);
    assert.ok(box.get("torch") > 0); assert.ok(tried.includes(2) && tried.includes(3), `the full one is passed over: ${tried}`); assert.ok(tried.filter(x => x === 1).length <= 2, `one try, or two at the same moment: ${tried}`); assert.ok(told.includes(1));
    assert.ok(t.logs.some(l => /didn't open.*left alone for 5 minutes/.test(l)), "it says so");
  } finally { C.useChest = use; I.putIntoChest = into; plugin._handmade(null); await t.close(); }
});
