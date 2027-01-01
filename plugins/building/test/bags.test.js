// What a crew on its own does with a full bag, and how it keeps out of deep water (all from the live run of 2026-12-29).
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const bag = require("../src/bag"), hand = require("../src/handmade"), planner = require("../src/planner"), { createTravel } = require("../src/travel"), { createAlone } = require("../src/alone");
const { setup } = require("./support/crew"), { createWorld } = require("./support/world"), { lib } = require("./support/build"), L = n => lib[n], reg = require("prismarine-registry")("1.21.4");
const fake = list => { const items = list.map((x, n) => ({ count: 64, slot: 9 + n, type: 1, ...(typeof x === "string" ? { name: x } : x) })); return { registry: { foodsByName: {} }, inventory: { items: () => items, slots: Object.assign([], Object.fromEntries(items.map(i => [i.slot, i]))), emptySlotCount: () => 36 - items.length } }; };

test("for a trip only what it isn't about goes, and never what the build needs finished", () => {
  const b = fake([...Array(10).fill("cobblestone"), ...Array(12).fill("sand"), "anvil", "iron_door", "chest", "hopper", ...Array(9).fill("oak_log")]), keep = new Set(["cobblestone", "sand", "anvil", "iron_door", "chest", "hopper", "oak_log"]), done = n => /anvil|door|chest|hopper/.test(n);
  const gone = bag.junk(b, { keep, want: 8, hard: true, done, trip: new Set(["cobblestone"]) }).map(i => i.name); assert.equal(gone.length, 7); assert.ok(gone.every(n => /sand|oak_log/.test(n)), gone.join());
  assert.equal(bag.junk(fake([...Array(34).fill("cobblestone"), "anvil"]), { keep, want: 8, hard: true, done, trip: new Set(["cobblestone"]) }).length, 0, "full of what it was sent for: time to go home");
});
test("one stack of wood is enough, whatever its kinds, and finished things go last, only for a tool or gear", () => {
  const logs = ["oak", "birch", "spruce", "jungle", "acacia", "dark_oak"].map((k, n) => ({ name: `${k}_log`, count: 10 + n })), keep = new Set([...logs.map(l => l.name), "glass", "white_bed", "chest", "sand"]), done = n => /glass|bed|chest/.test(n), names = (list, o) => bag.junk(fake(list), { keep, hard: true, done, ...o }).map(i => i.name);
  const full = [...logs, ...Array(26).fill("glass"), "white_bed", "chest", "diamond_pickaxe", "crafting_table"]; assert.deepEqual(names(full, { want: 4 }), ["oak_log", "birch_log", "spruce_log", "jungle_log"]);
  assert.equal(names(full, { want: 10 }).filter(n => /_log/.test(n)).length, 5); assert.ok(!names(full, { want: 10, last: true }).some(done), "there is room enough without them");
  assert.deepEqual(names([...Array(34).fill("glass"), "chest", "oak_log"], { want: 10 }), []); assert.deepEqual(names([...Array(34).fill("glass"), "chest", "oak_log"], { want: 10, last: true }), ["glass", "glass", "glass"]);
  assert.equal(names(full, { want: 10, trip: new Set(["oak_log", "sand"]) }).filter(n => /_log/.test(n)).length, 4, "two stacks for a trip that takes wood"); assert.ok(!names(full, { want: 10, spare: new Set(["birch_log"]) }).includes("birch_log"));
});
test("rock from a newer version of the game goes, a server's named rock stays", () => {
  const b = fake([{ name: "sandstone", customName: '{"translate":"vb.item.sulfur"}' }, { name: "sandstone", customName: '"Lucky Stone"' }, { name: "paper", customName: '"vb.item.sulfur key"' }]);
  assert.deepEqual(bag.junk(b, { want: 36, hard: true }).map(i => i.slot), [9]);
});
test("what only people make isn't looked for out there", () => {
  for (const n of ["observer", "comparator", "brewing_stand", "daylight_detector", "ender_chest", "chest"]) assert.ok(hand.madeOnly(reg, n), n);
  for (const n of ["cobblestone", "andesite", "sand", "clay", "terracotta", "oak_log", "poppy", "magma_block", "white_wool", "pumpkin"]) assert.ok(!hand.madeOnly(reg, n), n);
});
test("only goes over to a bot that is still at the build", async () => {
  const sent = [], bot = n => ({ username: n, world: "overworld", entity: { position: new Vec3(0, 65, 0), onGround: true } }), a = bot("a"), h = bot("h"), live = new Map([[1, a], [2, h]]); h.world = "the_end"; let at = true, leaves = false;
  const T = { worldOf: b => b.world, missing: () => false, standStill: async () => true, send: (b, m) => { sent.push(`${b.username} ${m}`); if (leaves) at = false; } }, travel = createTravel({ live, lib: () => T, scale: 0.01 }), s = { tpaCommand: "/tpa {bot}", acceptCommand: "/tpaccept {bot}", returnWaitSeconds: 0 }, go = host => travel.visit(a, 1, { id: 2, name: "h", bot: host, there: () => at }, s);
  at = false; assert.equal(await go(h), false); assert.deepEqual(sent, [], "it has left already"); at = true; leaves = true; assert.equal(await go(h), false); assert.equal(sent.length, 1, "it left in the meantime: nobody accepts");
  sent.length = 0; at = true; leaves = false; assert.equal(await go({ ...bot("h"), world: "the_end" }), false); assert.deepEqual(sent, [], "a bot object from before it logged in again");
});
test("out at sea with no land around it swims on until it finds some", { timeout: 90000 }, async () => {
  const w = await createWorld({ size: 7, build: ({ set }) => { for (let x = -40; x <= 75; x++) for (let z = -40; z <= 40; z++) for (let y = 60; y <= 64; y++) set(x, y, z, "water"); } });
  try {
    const b = await w.join("swimmer", new Vec3(20.5, 63, 0.5)), a = createAlone({ bot: b, id: 1, settings: () => ({ hikeMax: 0 }), team: {}, travel: createTravel({ lib: L, goals: w.goals }), lib: L, goals: w.goals, shared: () => ({}), box: { x1: 500, x2: 510, z1: 500, z2: 510 }, carried: () => 0, canReturn: () => true }), io = { check() {}, interrupted: () => false, say() {} };
    await new Promise(r => setTimeout(r, 1500)); assert.equal(await a.ashore(io), true); const p = b.entity.position; assert.ok(p.x > 75 || Math.abs(p.z) > 40 || p.x < -40, `${p}`); assert.ok(p.y >= 65 && b.entity.onGround, `${p}`);
  } finally { w.close(); }
});
// land in sight, but only up on a cliff, and one bot asked for /home and /tpa from the water for twelve minutes.
for (const way of ["a way round", "none"]) test(way === "none" ? "in water with walls all round: it uses /rtp, which goes at once, instead of asking for /home from the water" : "land close by behind a wall: it swims round to where it gets out", { timeout: 90000 }, async () => {
  const w = await createWorld({ size: 7, build: ({ set }) => { for (let x = -13; x <= 13; x++) for (let z = -13; z <= 13; z++) for (let y = 58; y <= 68; y++) { const edge = Math.max(Math.abs(x), Math.abs(z)), gap = way !== "none" && x > 10 && z > 8; set(x, y, z, edge > 11 && !(gap && y > 64) ? "stone" : edge > 11 ? "air" : y <= 64 ? "water" : "air"); } } });
  try {
    const b = await w.join("swimmer", new Vec3(-9.5, 64, -9.5)), sent = []; w.onChat((name, m) => { sent.push(m); if (m === "/rtp") w.teleport(name, new Vec3(60.5, 65, 60.5)); });
    const a = createAlone({ bot: b, id: 1, settings: () => ({ hikeMax: 0, rtpCommand: "/rtp", returnWaitSeconds: 1 }), team: {}, travel: createTravel({ lib: L, goals: w.goals }), lib: L, goals: w.goals, shared: () => ({}), box: { x1: 500, x2: 510, z1: 500, z2: 510 }, carried: () => 0, canReturn: () => true }), io = { check() {}, interrupted: () => false, say() {} };
    await new Promise(r => setTimeout(r, 1500)); const t0 = Date.now(); assert.equal(await a.ashore(io), true, `${b.entity.position}`); const p = b.entity.position; assert.ok(p.y >= 65 && b.entity.onGround, `${p}`); assert.deepEqual(sent, way === "none" ? ["/rtp"] : []); assert.ok(Date.now() - t0 < 80000);
    if (way !== "none") assert.ok(p.x > 10 && p.z > 7, `${p}`);
  } finally { w.close(); }
});
test("in deep water it swims ashore before it stands still, in shallow water it stays", { timeout: 60000 }, async () => {
  const w = await createWorld({ size: 5, build: ({ set }) => { for (let x = -8; x <= 8; x++) for (let z = -8; z <= 8; z++) for (let y = 54; y <= 64; y++) set(x, y, z, "water"); set(30, 64, 30, "water"); } });
  try {
    const b = await w.join("swimmer", new Vec3(0.5, 60, 0.5)), a = createAlone({ bot: b, id: 1, settings: () => ({ hikeMax: 0 }), team: {}, travel: createTravel({ lib: L, goals: w.goals }), lib: L, goals: w.goals, shared: () => ({}), box: { x1: 500, x2: 510, z1: 500, z2: 510 }, carried: () => 0, canReturn: () => true }), io = { check() {}, interrupted: () => false, say() {} };
    await new Promise(r => setTimeout(r, 1500)); assert.equal(await a.ashore(io), true); const p = b.entity.position; assert.ok(Math.max(Math.abs(p.x), Math.abs(p.z)) > 8 && p.y >= 65, `${p}`);
    w.teleport("swimmer", new Vec3(30.5, 64, 30.5)); await new Promise(r => setTimeout(r, 1500)); const q = b.entity.position.clone(); assert.equal(await a.ashore(io), true); assert.ok(b.entity.position.distanceTo(q) < 0.5, "a puddle is no danger");
  } finally { w.close(); }
});
for (const on of [true, false]) test(on ? "when that is switched on, its keys and other special things go into the first chests of the storage room" : "as it comes, they stay in the bag and no chest is opened for them", { timeout: 120000 }, async () => {
  const plan = { rooms: [{ type: "storage", options: {} }], site: "ground", floors: 0 }, HOME = new Vec3(-1.5, 65, 0.5), C = lib.trade.chests, I = lib.trade.inventory, use = C.useChest, into = I.putIntoChest, plain = lib.clicks.plain, opened = [], put = [];
  C.useChest = async (bot, p, o, fn) => { opened.push(p); return { matched: true, value: await fn({ p }) }; }; I.putIntoChest = async (bot, w, pick) => { const l = bot.inventory.items().filter(pick); for (const i of l) { put.push(i.name); bot.inventory.slots[i.slot] = null; } return l.length; }; lib.clicks.plain = i => !!i && !/paper|breeze_rod|shield/.test(i.name) && plain(i);
  const t = await setup({ size: 8, others: { gathering: { canGather: () => true, cancelCollect() {}, collect: async () => { await t.wait(500); return { ok: false, got: 0, message: "nothing here" }; } } } });
  try {
    const lead = t.add(), mate = t.add(); for (const x of [lead, mate]) { await t.enter(x.id, HOME, "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; }
    const r = await t.call("post", "/building/builds", {}, { name: "Out there", plan }), bid = r.out.result.id, c = await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "3 65 0", dimension: "the_end", ...(on ? { keepsakes: true } : {}) }); assert.equal(c.code, 200, c.out.error);
    const bp = planner.build(planner.validate(plan, planner.DEFAULTS, t.w.registry), t.w.registry), e = bp.entrance, chests = []; for (let y = 0; y < bp.sy; y++) for (let z = 0; z < bp.sz; z++) for (let x = 0; x < bp.sx; x++) { const s = bp.get(x, y, z); if (s?.name === "chest") chests.push([3 - e.x + x, 65 - e.y + y, z - e.z, s]); }
    assert.ok(chests.length > 2); for (const [x, y, z, s] of chests.slice(0, 2)) t.w.set(x, y, z, "chest", s.props);
    const b = t.live.get(lead.id); t.w.give(b.username, "paper", 3); t.w.give(b.username, "breeze_rod", 2); t.w.give(b.username, "shield", 1); t.w.give(b.username, "bread", 10); t.w.give(b.username, "stick", 2); await t.wait(500);
    const s = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(s.code, 200, s.out.error);
    if (!on) { await t.wait(20000); assert.deepEqual([opened, put], [[], []]); assert.equal(b.inventory.items().filter(i => /paper|breeze_rod|shield/.test(i.name)).length, 3); assert.equal((await t.view()).builds.find(x => x.id === bid).keepsakes, false); return; }
    assert.ok(await t.until(() => put.length, 60000), JSON.stringify((await t.view()).bots.map(x => x.work))); assert.deepEqual(put.sort(), ["breeze_rod", "paper", "shield"]); assert.ok(chests.slice(0, 2).some(([x, y, z]) => opened[0].x === x && opened[0].y === y && opened[0].z === z), JSON.stringify([opened, chests.slice(0, 2)]));
  } finally { C.useChest = use; I.putIntoChest = into; lib.clicks.plain = plain; await t.close(); }
});

// When the base needs something one bot goes for it, puts it into the crew's storage and does something else.
test("one bot of a crew fetches a thing for everybody, others go for something else, and plans follow what happens", () => {
  const { createBoard } = require("../src/board"); let t = 1000, stock = { glass: 20 }; const team = { carrying: new Map([[1, new Map()], [2, new Map([["redstone", 4]])], [3, new Map()]]), making: new Map() };
  const project = { needs: () => [{ item: "glass", count: 100 }, { item: "redstone", count: 30 }, { item: "observer", count: 8 }, { item: "glass", count: 60 }, { item: "cactus", count: 12 }, { item: "loom", count: 1 }] };
  const b = createBoard({ project, team, stock: n => stock[n] || 0, pace: n => n === "redstone" ? 20 : 2, now: () => t }), can = n => n !== "observer";
  assert.deepEqual(b.open().slice(0, 3), [{ item: "glass", count: 140 }, { item: "redstone", count: 26 }, { item: "observer", count: 8 }]);
  const one = b.next(1, { can }); assert.deepEqual(one, [{ item: "glass", count: 140 }, { item: "redstone", count: 26 }, { item: "cactus", count: 12 }]); team.making.set(1, new Map(one.map(x => [x.item, x.count])));
  assert.deepEqual(b.next(3, { can }), [], "a single one may have been put down just now"); t += 4000; assert.deepEqual(b.next(3, { can }), [{ item: "loom", count: 1 }], "nobody goes for the same thing"); assert.equal(b.turn(3, 0, 6), false, "one at a time in a small crew"); assert.equal(b.turn(3, 5, 8), true); assert.equal(b.turn(2, 9, 8), false, "bot 3 has less to place"); 
  team.making.delete(1); b.brought("glass", 128); assert.equal(b.open().find(x => x.item === "glass").count, 12, "what it brought is being sorted"); t += 5 * 60000; stock.glass = 148; assert.equal(b.open().find(x => x.item === "glass").count, 12);
  assert.equal(b.open()[1].item, "redstone", "it died on the way: open again");
});
test("a part bought for something nobody can make from raw things alone is of use: it isn't thrown away or sold again", () => {
  const reg = require("prismarine-registry")("26.1"), hand = require("../src/handmade"), bag = require("../src/bag"), s = bag.useful(reg, [{ item: "brewing_stand", count: 1 }, { item: "observer", count: 4 }], hand.plan);
  for (const n of ["blaze_rod", "quartz", "cobblestone", "redstone"]) assert.ok(s.has(n), n); assert.ok(!s.has("ender_pearl"));
});
// the walls waited for blocks while three bots filled their bags with slabs for the floors above.
test("a trip brings first what the work stands still for, but not all the build will ever take of it", () => {
  const { createBoard } = require("../src/board"), steps = [{ item: "slab", count: 600 }, { item: "deepslate", count: 1400 }, { item: "slab", count: 1200 }, { item: "deepslate", count: 9000 }];
  const make = more => createBoard({ project: { needs: () => steps, steps: () => steps }, team: { carrying: new Map(), making: new Map() }, pace: () => 0.5, now: () => 1000 }).next(1, { room: 40, ...more });
  const b = l => l.map(x => [x.item, x.count]); assert.deepEqual(b(make())[0], ["slab", 1152]); assert.deepEqual(b(make({ waits: n => n === "deepslate" })), [["deepslate", 1408], ["slab", 1152]]);
});
// "threw 7 stacks away to make room", cobbled deepslate among them, while the walls waited for it.
test("what the plan still takes is never thrown away, not for gear either, only when it can't even make a pickaxe", () => {
  const fill = (n, item) => Array(n).fill(item), need = n => ({ cobbled_deepslate: 640, cobbled_deepslate_slab: 256 })[n] || 0, keep = new Set(["cobbled_deepslate", "cobbled_deepslate_slab", "raw_iron"]), done = n => /slab/.test(n);
  const gone = (list, o) => bag.junk(fake(list), { keep, need, done, want: 8, hard: true, stoneToo: true, ...o }).map(i => i.name).sort();
  const full = [...fill(10, "cobbled_deepslate"), ...fill(4, "cobbled_deepslate_slab"), ...fill(22, "raw_iron")]; for (const o of [{}, { stoneToo: false }, { trip: new Set(["sand"]) }, { last: true }]) assert.deepEqual([...new Set(gone(full, o))], ["raw_iron"], JSON.stringify(o));
  assert.deepEqual(gone([...fill(14, "cobbled_deepslate"), ...fill(4, "cobbled_deepslate_slab"), ...fill(18, "raw_iron")], { want: 30 }).filter(n => n === "cobbled_deepslate").length, 4, "more than the plan takes may go");
  const only = [...fill(32, "cobbled_deepslate"), ...fill(4, "cobbled_deepslate_slab")], all = n => need(n) && 9999; assert.deepEqual(gone(only, { need: all }), []); assert.equal(gone(only, { need: all, last: true }).length, 3);
});
// a bot sent for logs threw all but two stacks away, over and over, while 1,000 chests waited for wood.
test("logs that become chests count as needed, of whatever kind, up to what is still to be made", () => {
  const reg = require("prismarine-registry")("26.1"), hand = require("../src/handmade"), per = n => bag.logsIn(reg, n, hand.plan); assert.equal(per("chest"), 2); assert.ok(per("oak_door") > 0 && per("white_bed") > 0); for (const n of ["cobbled_deepslate_slab", "glass", "oak_log_"]) assert.equal(per(n), 0, n);
  const pile = (n, item) => Array(n).fill({ name: item, count: 64 }), has = [...pile(6, "oak_log"), ...pile(2, "birch_log"), { name: "sand", count: 64 }]; assert.deepEqual(["oak_log", "birch_log", "spruce_log"].map(n => bag.logsKept(n, has, 448)), [384, 64, 0]); assert.equal(bag.logsKept("oak_log", [], 100), 100);
  const list = [...Array(8).fill("oak_log"), ...Array(3).fill("birch_log"), ...Array(25).fill("raw_iron")], keep = new Set(["oak_log", "birch_log"]);
  const gone = left => bag.junk(fake(list), { keep, want: 12, hard: true, trip: new Set(["oak_log"]), need: n => bag.logsKept(n, fake(list).inventory.items(), left) }).map(i => i.name).filter(n => /_log/.test(n)).length;
  assert.equal(gone(0), 0); const tight = [...Array(20).fill("oak_log"), ...Array(16).fill("glass")], g2 = left => bag.junk(fake(tight), { keep: new Set(["oak_log", "glass"]), want: 12, hard: true, trip: new Set(["oak_log"]), done: n => n === "glass", need: n => bag.logsKept(n, fake(tight).inventory.items(), left) }).filter(i => i.name === "oak_log").length;
  assert.equal(g2(0), 12); assert.equal(g2(640), 8, "what is beyond that may go, but for the two a trip for wood keeps anyway");
});
