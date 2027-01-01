// A crew's own gear: what counts as missing, and one bot that makes itself a full diamond set with the
// real Gathering plugin and handmade.js before it places the first block.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const kit = require("../src/kit"), bag = require("../src/bag"), { setup } = require("./support/crew"), { addBenches } = require("./support/benches"), hand = require("../src/handmade"), gathering = require("../../gathering");
const it = (name, more = {}) => ({ name, count: 1, maxDurability: 400, durabilityUsed: 0, ...more });
const fake = (bag, worn = {}) => ({ inventory: { items: () => bag, slots: Object.assign([], worn) } });

test("knows what is missing, worn out or good enough already", () => {
  assert.equal(kit.missing(fake([])).length, 9); assert.equal(kit.cost(kit.missing(fake([]))), 35); assert.equal(kit.missing(fake([]))[0], "diamond_pickaxe");
  assert.deepEqual(kit.missing(fake(["pickaxe", "sword", "axe", "shovel", "hoe"].map(k => it(`netherite_${k}`)), { 5: it("diamond_helmet"), 6: it("elytra"), 7: it("iron_leggings"), 8: it("diamond_boots", { durabilityUsed: 395 }) })), ["diamond_leggings", "diamond_boots"]);
  assert.deepEqual(kit.bare(fake([it("iron_boots")], { 5: it("diamond_helmet") })), ["chestplate", "leggings"]); assert.ok(kit.isGear("diamond") && !kit.isGear("cobblestone"));
  const steps = [[], [it("wooden_pickaxe")], [it("iron_pickaxe")], [it("iron_pickaxe"), it("diamond", { count: 3 })], [it("diamond_pickaxe")], [it("diamond_pickaxe"), it("diamond", { count: 9 })]].map(l => kit.todo(fake(l))); assert.deepEqual(steps, [...steps].sort((a, b) => b - a)); assert.equal(new Set(steps).size, steps.length, "every step counts");
  assert.deepEqual(kit.ready(fake([it("diamond_pickaxe"), it("diamond_chestplate"), it("diamond", { count: 5 })])), ["diamond_helmet", "diamond_boots", "diamond_sword", "diamond_axe", "diamond_shovel", "diamond_hoe"]);
});

test("knows what it can throw away", () => {
  const bot = (list, worn = {}) => ({ ...fake(list.map((x, n) => ({ slot: 9 + n, count: 64, name: x })), worn), registry: { foodsByName: { bread: {}, rotten_flesh: {} } } }), names = (b, o) => { b.inventory.emptySlotCount = () => 36 - b.inventory.items().length; return bag.junk(b, o).map(i => i.name).sort(); };
  assert.deepEqual(names(bot(["flint", "oak_boat", "bread", "rotten_flesh", "crafting_table", "coal", "raw_iron", "water_bucket", "water_bucket", "diamond"]), {}), ["flint", "oak_boat", "rotten_flesh"]);
  assert.deepEqual(names(bot(["wooden_pickaxe", "stone_pickaxe", "iron_pickaxe", "diamond_pickaxe", "iron_sword", "diamond_sword", "iron_boots", "iron_helmet"], { 8: it("diamond_boots") }), {}), ["iron_boots", "iron_sword", "stone_pickaxe", "wooden_pickaxe"]);
  const many = Array(30).fill("cobblestone"), keep = new Set(["cobblestone"]); assert.equal(names(bot(many), { keep, want: 10 }).length, 0); assert.equal(names(bot(many), { keep, want: 10, stoneToo: true }).length, 4); assert.equal(names(bot(many), { want: 10 }).length, 4);
  const slabs = [...Array(11).fill("cobblestone_slab"), "dirt"], some = new Set(["cobblestone_slab"]), need = () => 130; assert.equal(names(bot(slabs), { keep: some, need }).length, 8, "more slabs than are left to place"); assert.equal(names(bot([...slabs, ...Array(24).fill("raw_iron")]), { keep: new Set([...some, "raw_iron"]), need, want: 10, stoneToo: true }).length, 8, "what the plan takes stays");
  assert.ok(bag.useful(require("prismarine-registry")("1.21.4"), [{ item: "white_bed", count: 1 }, { item: "glass", count: 1 }], hand.plan).has("sand"));
  const heaps = [...Array(20).fill("sand"), ...Array(14).fill("raw_iron"), "oak_log", "iron_pickaxe"], all = new Set(["sand", "raw_iron", "oak_log"]); assert.equal(names(bot(heaps), { keep: all, want: 10 }).length, 0);
  const gone = names(bot(heaps), { keep: all, want: 10, stoneToo: true, hard: true }); assert.equal(gone.length, 10); assert.ok(!gone.some(n => /log|pickaxe/.test(n)));
  assert.equal(names(bot([...Array(35).fill("raw_iron"), "oak_log"]), { keep: all, want: 10, hard: true }).length, 10);
  // the only stone pickaxe went, twice.
  const tool = (name, digs, max = { wooden: 59, stone: 131, iron: 250, diamond: 1561 }[name.split("_")[0]]) => it(name, { maxDurability: max, durabilityUsed: max - digs }), gone_ = l => { const b = { ...fake(l.map((x, n) => Object.assign(x, { slot: 9 + n }))), registry: { foodsByName: {} } }; b.inventory.emptySlotCount = () => 0; return bag.junk(b, { want: 10, hard: true }).map(i => `${i.name} ${i.maxDurability - i.durabilityUsed}`).sort(); };
  assert.deepEqual(gone_([tool("wooden_pickaxe", 50), tool("wooden_pickaxe", 40), tool("stone_pickaxe", 100)]), ["wooden_pickaxe 40"], "stone is better than wood");
  assert.deepEqual(gone_([tool("wooden_pickaxe", 50), ...Array.from({ length: 4 }, () => tool("stone_pickaxe", 131)), tool("iron_pickaxe", 2)]), ["iron_pickaxe 2", "wooden_pickaxe 50"], "the spare ones for a long trip stay");
  assert.deepEqual(gone_([tool("iron_pickaxe", 5), tool("stone_pickaxe", 90)]), []); assert.deepEqual(gone_([tool("iron_pickaxe", 3)]), [], "a worn one is better than none");
  assert.deepEqual(gone_([tool("iron_pickaxe", 250), tool("diamond_pickaxe", 1500), tool("stone_pickaxe", 131)]), ["stone_pickaxe 131"]);
  for (const k of ["sword", "axe", "shovel"]) assert.deepEqual(gone_([tool(`wooden_${k}`, 59), tool(`stone_${k}`, 100), tool(`diamond_${k}`, 5)]), [`diamond_${k} 5`, `wooden_${k} 59`], k);
  assert.deepEqual(names(bot([...Array(30).fill("water_bucket"), "diamond", "bread", "rotten_flesh", "cobblestone", "oak_log", "oak_planks"]), { hard: true, want: 30 }), ["rotten_flesh"]); assert.deepEqual(names(bot(["rotten_flesh"]), {}), [], "all it has to eat");
  assert.ok(!names(bot([...Array(35).fill("sand"), "raw_iron"]), { keep: all, want: 34, hard: true, spare: new Set(["raw_iron"]) }).includes("raw_iron"));
  const at = (x, z) => ({ entity: { position: new Vec3(x, 65, z) }, blockAt: q => ({ boundingBox: q.y <= 64 && q.x >= 0 && q.x < 8 && q.z >= 0 && q.z < 8 ? "block" : "empty" }) });
  const s = bag.openSide(at(6.5, 3.5)); assert.deepEqual([s.dx, s.dz], [1, 0], "over the edge is best"); assert.equal(bag.openSide(at(3.5, 3.5)).far, 5);
});

// diamond leggings and a diamond pickaxe were thrown away for a bit of room.
test("good diamond gear it has twice is never thrown away, only what is worn out or worse", async () => {
  const at = l => l.map((x, n) => Object.assign(x, { slot: 9 + n })), all = l => { const b = { ...fake(at(l), { 7: it("diamond_leggings", { slot: 7, durabilityUsed: 200 }) }), registry: { foodsByName: {} } }; b.inventory.emptySlotCount = () => 0; return b; };
  const gone = b => bag.junk(b, { want: 30, hard: true, stoneToo: true, last: true }).map(i => i.name).sort(), l = () => [it("diamond_leggings"), it("diamond_leggings", { durabilityUsed: 395 }), it("iron_leggings"), it("diamond_sword"), it("diamond_sword", { durabilityUsed: 9 }), it("stone_sword")];
  const b = all(l()); assert.deepEqual(gone(b), ["diamond_leggings", "iron_leggings", "stone_sword"]); assert.deepEqual(kit.spares(b, b.inventory.items()).map(i => [i.name, i.durabilityUsed]).sort(), [["diamond_leggings", 0], ["diamond_sword", 9]]);
  const worn = all([it("diamond_leggings")]); worn.inventory.slots[7].durabilityUsed = 399; assert.deepEqual(kit.spares(worn, worn.inventory.items()), [], "what it wears is about to break: this one is next");
  const heap = all(Array.from({ length: 14 }, () => it("diamond_boots"))); assert.equal(kit.spares(heap, heap.inventory.items()).length, 9); assert.equal(gone(heap).length, 4, "not without end");
  const thrown = [], over = { ...fake([it("diamond_boots", { slot: 9 }), it("iron_boots", { slot: 10 })], { 8: it("netherite_boots", { slot: 8 }) }), entity: { position: new Vec3(0, 65, 0) }, tossStack: async i => { thrown.push(i.name); over.inventory.slots[i.slot] = null; const f = over.inventory.items; over.inventory.items = () => f().filter(x => x !== i); } };
  for (const i of over.inventory.items()) { over.inventory.slots[i.slot] = i; i.type = i.slot; } await kit.wear(over, { drop: true }); assert.deepEqual(thrown, ["iron_boots"], "taking off");
});

// a server's keys are paper with a name, and its starter gear has one too. Nothing like that may ever go.
test("never throws away what has a name of its own", async () => {
  const thrown = [], key = it("paper", { slot: 9, type: 1, customName: "Vote Key" }), paper = it("paper", { slot: 9, type: 1 }), boots = it("iron_boots", { slot: 10, type: 2, customName: "Starter Boots" }), old = it("iron_boots", { slot: 11, type: 2 });
  const bot = { ...fake([key, boots, old], { 8: it("diamond_boots", { slot: 8, type: 3 }), 9: key, 10: boots, 11: old }), entity: { position: new Vec3(0, 65, 0) }, blockAt: () => ({ boundingBox: "empty" }), look: async () => {}, registry: { foodsByName: {} } };
  bot.tossStack = async i => { thrown.push(i.customName || i.name); bot.inventory.slots[i.slot] = null; const items = bot.inventory.items; bot.inventory.items = () => items().filter(x => x !== i); }; bot.inventory.emptySlotCount = () => 0;
  assert.equal(await bag.empty(bot, [paper]), 0, "the slot holds a key by now"); await kit.wear(bot, { drop: true }); await bag.empty(bot, bag.junk(bot, { want: 36, hard: true, stoneToo: true })); assert.equal(await bag.toss(bot, key, () => true), false); assert.deepEqual(thrown, ["iron_boots"]);
});

const JUNK = ["flint", "wheat_seeds", "feather", "oak_boat", "string", "bone", "arrow", "clay_ball", "leather_boots", "poppy", "dandelion", "brown_mushroom", "red_mushroom", "egg", "ink_sac", "paper", "sugar", "bowl", "cactus", "kelp", "lapis_lazuli", "redstone", "gunpowder", "slime_ball", "rotten_flesh"];
const LOOT = { stone: "cobblestone", grass_block: "dirt", coal_ore: "coal", iron_ore: "raw_iron", diamond_ore: "diamond" };
for (const bare of [false, true]) test(bare ? "with nothing at all: from a tree up to the diamond set" : "makes itself a full diamond set first, wears it, and then builds", { timeout: bare ? 590000 : 400000 }, async () => {
  const t = await setup({ rtp: { at: new Vec3(-60.5, 65, 60.5), world: "overworld" }, build: ({ set }) => {
    for (let x = 20; x <= 22; x++) for (let z = 20; z <= 22; z++) set(x, 65, z, "cobblestone");
    for (let x = -72; x < -48; x++) for (let z = 50; z < 72; z++) { const k = (x * 3 + z * 5 + 900) % 7; if (k === 0) set(x, 62, z, "diamond_ore"); else if (k === 3) set(x, 62, z, "iron_ore"); else if (k === 5) set(x, 61, z, "coal_ore"); set(x, 63, z, "andesite"); }
    for (const [x, z] of [[-70, 48], [-75, 56], [-46, 52], [-66, 74], [-78, 66], [-46, 70]]) { for (let y = 65; y < 70; y++) set(x, y, z, "spruce_log", { axis: "y" }); for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let y = 68; y < 71; y++) set(x + a, y, z + b, "spruce_leaves", { persistent: "true" }); }
  } });
  addBenches(t.w, null, { ms: 60 }); hand._test.fast(60); t.w.loot = n => n in LOOT ? LOOT[n] : /leaves/.test(n) ? null : t.w.registry.itemsByName[n] ? n : null; gathering.init({ ...t.ctx, bot: t.ctx.bot }); let fed;
  try {
    const lead = t.add(); await t.enter(lead.id, new Vec3(-1.5, 65, 0.5), "the_end"); const r0 = await t.call("post", "/building/copy", {}, { bot: lead.id, corner1: "20 65 20", corner2: "22 65 22", mode: "copy", name: "Floor" }); assert.equal(r0.code, 200, r0.out.error); const bid = r0.out.result.id;
    await t.call("put", "/building/builds/:bid", { bid }, { at: "3 65 -3", returnWaitSeconds: 0, walkMax: 40, alone: true });
    const b = t.live.get(lead.id); if (!bare) for (const [n, c] of [["iron_pickaxe", 1], ["spruce_log", 32], ["cobblestone", 40], ["coal", 16], ["bread", 32], ...JUNK.map(n => [n, 3]), ["gravel", 640]]) t.w.give(b.username, n, c);
    if (!bare) { await t.wait(500); assert.equal(b.inventory.emptySlotCount(), 0, "the bag should be full"); }
    fed = setInterval(() => { const x = t.live.get(lead.id); if (x && !x.inventory.items().some(i => i.name === "bread")) t.w.give(x.username, "bread", 16); }, 500);
    const mate = t.add(); await t.enter(mate.id, new Vec3(-1.5, 65, 0.5), "the_end"); for (const x of [lead, mate]) t.homes[x.name] = { at: new Vec3(-1.5, 65, 0.5), world: "the_end" };
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    await t.wait(2500); await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    const work = async () => (await t.view()).bots.find(x => x.id === lead.id).work; let early = 0;
    const ok = await t.until(async () => { const w = await work(); if (w?.gear?.length) early = Math.max(early, w.placed); return w && w.gear && !w.gear.length; }, bare ? 510000 : 330000);
    assert.ok(ok, JSON.stringify(await work())); assert.equal(early, 0, "it built before it had its gear");
    assert.deepEqual([5, 6, 7, 8].map(s => t.live.get(lead.id).inventory.slots[s]?.name), ["diamond_helmet", "diamond_chestplate", "diamond_leggings", "diamond_boots"]);
    assert.ok(await t.until(async () => (await t.view()).builds.find(x => x.id === bid).done, 60000), JSON.stringify(await work()));
  } finally { clearInterval(fed); await gathering.shutdown(); await t.close(); }
});

test("builds with what it carries, before it goes out for helper blocks", { timeout: 60000 }, async () => {
  const asked = [], t = await setup({ build: ({ set }) => { for (let x = 20; x <= 22; x++) for (let z = 20; z <= 22; z++) set(x, 65, z, "cobblestone"); }, others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { asked.push(q.item); await t.wait(1000); return { ok: false, got: 0, message: "nothing here" }; } } } });
  try {
    const lead = t.add(), mate = t.add(), HOME = new Vec3(-1.5, 65, 0.5); await t.enter(lead.id, HOME, "the_end"); const r0 = await t.call("post", "/building/copy", {}, { bot: lead.id, corner1: "20 65 20", corner2: "22 65 22", mode: "copy", name: "Floor" }), bid = r0.out.result.id;
    await t.call("put", "/building/builds/:bid", { bid }, { at: "3 65 -3", returnWaitSeconds: 0, walkMax: 40, alone: true });
    const b = t.live.get(lead.id); for (const n of ["pickaxe", "sword", "axe", "shovel", "hoe", "helmet", "chestplate", "leggings", "boots"]) t.w.give(b.username, `diamond_${n}`, 1); for (const [n, c] of [["bread", 32], ["dirt", 1], ["cobblestone", 187]]) t.w.give(b.username, n, c);
    await t.enter(mate.id, HOME, "the_end"); for (const x of [lead, mate]) t.homes[x.name] = { at: HOME, world: "the_end" };
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    assert.ok(await t.until(async () => (await t.view()).builds.find(x => x.id === bid).done, 40000), JSON.stringify((await t.view()).bots.map(x => x.work))); assert.ok(!t.said.includes(`${lead.name} /rtp`), "it went out first");
  } finally { await t.close(); }
});

// bots whose bag was full went gathering for the build instead of finishing their gear.
test("with a bag full of materials it still finishes its gear before it goes out for the build", { timeout: 240000 }, async () => {
  const asked = [], t = await setup({ rtp: { at: new Vec3(-60.5, 65, 60.5), world: "overworld" }, build: ({ set }) => { for (let x = 20; x <= 22; x++) for (let z = 20; z <= 22; z++) set(x, 65, z, "blue_wool"); }, others: { gathering: { canGather: () => true, cancelCollect() {},
    // The mine: brings what it is asked for, but the bag fills up with rock after a few diamonds.
    collect: async (id, q) => { const b = t.live.get(id), some = q.item === "diamond" ? Math.min(2, q.count) : q.count; asked.push({ item: q.item, count: q.count, gear: kit.missing(b).length, free: b.inventory.emptySlotCount() }); await t.wait(300); t.w.give(b.username, q.item, some); if (some < q.count) t.w.give(b.username, "tuff", 64 * 36); await t.wait(300); return { ok: some === q.count, got: some, message: some === q.count ? "" : "inventory full" }; } } } });
  addBenches(t.w, null, { ms: 60 }); hand._test.fast(60);
  try {
    const lead = t.add(), mate = t.add(), HOME = new Vec3(-1.5, 65, 0.5); await t.enter(lead.id, HOME, "the_end"); const r0 = await t.call("post", "/building/copy", {}, { bot: lead.id, corner1: "20 65 20", corner2: "22 65 22", mode: "copy", name: "Floor" }), bid = r0.out.result.id;
    await t.call("put", "/building/builds/:bid", { bid }, { at: "3 65 -3", returnWaitSeconds: 0, walkMax: 40, alone: true });
    const b = t.live.get(lead.id); for (const n of ["iron_pickaxe", "iron_sword", "iron_helmet", "iron_boots", "diamond_leggings", "diamond_chestplate"]) t.w.give(b.username, n, 1); for (const [n, c] of [["bread", 64], ["diamond", 9], ["string", 64 * 40]]) t.w.give(b.username, n, c);
    await t.wait(500); assert.equal(b.inventory.emptySlotCount(), 0);
    await t.enter(mate.id, HOME, "the_end"); for (const x of [lead, mate]) t.homes[x.name] = { at: HOME, world: "the_end" };
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    const ok = await t.until(() => { const x = t.live.get(lead.id); return x?.entity && !kit.missing(x).length; }, 200000), early = asked.filter(x => x.gear && !/diamond|_log|raw_iron|coal|stone/.test(x.item));
    if (process.env.VERBOSE) console.log(asked, t.said.slice(-10)); assert.ok(ok, JSON.stringify([asked, (await t.view()).bots.map(x => x.work)]));
    assert.deepEqual(early, [], "it went out for the build first"); assert.ok(asked.filter(x => x.item === "diamond").length >= 3 && asked.every(x => x.free >= 6), JSON.stringify(asked));
  } finally { await t.close(); }
});

// no pickaxe and a bag full of things for the build, so the planks had no slot, over and over.
for (const [name, broken, pool] of [["and it is full of materials", false], ["and its pickaxe breaks out there", true], ["and never in the water, where it lands", false, true], ["and swims out where there is no lava", false, "lava"]]) test(`a bot for the build without a pickaxe makes itself one first, ${name}`, { timeout: 200000 }, async () => {
  const asked = [], t = await setup({ rtp: { at: new Vec3(-60.5, 65, 60.5), world: "overworld" }, build: ({ set }) => { for (let x = 20; x <= 22; x++) for (let z = 20; z <= 22; z++) set(x, 65, z, x === 21 ? "glass" : "stone_bricks");
    if (pool) for (let x = -69; x <= -53; x++) for (let z = 53; z <= 69; z++) for (let y = 61; y <= 64; y++) set(x, y, z, "water");
    if (pool === "lava") for (let n = -70; n <= 70; n++) { if (n <= -52) set(n, 64, 52, "lava"); if (n >= 52) for (const x of [-52, -70]) set(x, 64, n, "lava"); } }, others: { gathering: { canGather: () => true, cancelCollect() {},
    collect: async (id, q) => { const b = t.live.get(id), can = hand.canDig(b, q.item); asked.push({ item: q.item, can, picks: b.inventory.items().filter(i => /_pickaxe$/.test(i.name)).length }); await t.wait(200);
      if (broken && q.item === "sand" && asked.filter(x => x.item === "sand").length === 1) for (const n of ["wooden_pickaxe", "stone_pickaxe", "iron_pickaxe"]) t.w.take(b.username, n, 9);
      if (can) t.w.give(b.username, q.item, q.count); await t.wait(300); return { ok: can, got: can ? q.count : 0, message: can ? "" : "needs a better tool" }; } } } });
  addBenches(t.w, null, { ms: 60 }); hand._test.fast(60); const make = hand.make, wet = []; hand.make = (b, ...a) => { wet.push([0, 1].some(y => b.blockAt(b.entity.position.offset(0, y, 0))?.name === "water")); return make(b, ...a); };
  try {
    const lead = t.add(), mate = t.add(), HOME = new Vec3(-1.5, 65, 0.5); await t.enter(lead.id, HOME, "the_end"); const r0 = await t.call("post", "/building/copy", {}, { bot: lead.id, corner1: "20 65 20", corner2: "22 65 22", mode: "copy", name: "Floor" }), bid = r0.out.result.id;
    await t.call("put", "/building/builds/:bid", { bid }, { at: "3 65 -3", returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false });
    const b = t.live.get(lead.id); let burnt = 0;
    b.on("physicsTick", () => { const p = b.entity?.position; if (p && [-0.3, 0.3].some(x => [-0.3, 0.3].some(z => [0.01, 0.4].some(y => b.blockAt(p.offset(x, y, z))?.name === "lava")))) burnt++; });
    t.w.give(b.username, "bread", 64); if (!broken) for (const [n, c] of [["oak_log", 20], ["cobblestone", 64 * 2], ["sand", 64 * 32]]) t.w.give(b.username, n, c);
    await t.wait(500); if (!broken) assert.equal(b.inventory.emptySlotCount(), 0);
    await t.enter(mate.id, HOME, "the_end"); for (const x of [lead, mate]) t.homes[x.name] = { at: HOME, world: "the_end" };
    const r = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(r.code, 200, r.out.error);
    await t.call("post", "/building/bots/:id/stop", { id: mate.id });
    const mine = () => t.live.get(lead.id)?.inventory.items().map(i => i.name) || [], ok = await t.until(async () => (await t.view()).builds.find(x => x.id === bid).done, 150000);
    if (process.env.VERBOSE) console.log(asked, mine()); assert.ok(ok, JSON.stringify([asked, mine(), (await t.view()).bots.map(x => x.work)])); assert.ok(mine().some(n => /_pickaxe$/.test(n)), "it has one"); assert.ok(asked.every(x => x.can), JSON.stringify(asked)); assert.ok(wet.length && !wet.includes(true), "it crafted in the water"); assert.equal(burnt, 0, "it touched lava");
  } finally { hand.make = make; await t.close(); }
});
