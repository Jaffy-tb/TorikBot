const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const crops = require("../src/crops");
const store = require("../src/store");
const { createRunner } = require("../src/runner");

const NAMES = ["air", "farmland", "soul_sand", "dirt", "wheat", "carrots", "potatoes", "beetroots", "nether_wart", "sugar_cane", "cactus", "bamboo",
  "melon", "pumpkin", "cocoa", "jungle_log", "sweet_berry_bush", "cave_vines", "cave_vines_plant", "sand", "melon_stem", "attached_melon_stem"];
const registry = { blocksByName: Object.fromEntries(NAMES.map((n, i) => [n, { id: i, name: n }])), foodsByName: { carrot: {}, potato: {} } };

// A world from a map of "x,y,z" -> { name, props }.
function fakeBot(blocks = {}, { at = new Vec3(0.5, 65, 0.5), inv = [] } = {}) {
  const bot = new EventEmitter();
  bot.registry = registry;
  bot.entity = { position: at.clone(), eyeHeight: 1.62 };
  bot.entities = {};
  const get = p => blocks[`${p.x},${p.y},${p.z}`] || { name: "air", props: {} };
  bot.blockAt = p => { const b = get(p); return { name: b.name, position: p.clone ? p.clone() : new Vec3(p.x, p.y, p.z), getProperties: () => b.props || {} }; };
  bot.findBlocks = ({ matching, point, maxDistance }) => {
    const want = new Set(matching), out = [];
    for (const [k, b] of Object.entries(blocks)) {
      if (!want.has(registry.blocksByName[b.name].id)) continue;
      const [x, y, z] = k.split(",").map(Number), p = new Vec3(x, y, z);
      if (p.distanceTo(point) <= maxDistance) out.push(p);
    }
    return out;
  };
  const slots = new Array(46).fill(null);
  inv.forEach((it, i) => { slots[9 + i] = { ...it, slot: 9 + i }; });
  bot.inventory = { slots, items: () => slots.filter((s, i) => s && i >= 9 && i <= 44), emptySlotCount: () => slots.slice(9, 45).filter(s => !s).length };
  bot._blocks = blocks;
  return bot;
}
const field = () => {
  const b = {};
  for (let x = 0; x < 4; x++) for (let z = 0; z < 3; z++) b[`${x},63,${z}`] = { name: "farmland" };
  b["0,64,0"] = { name: "wheat", props: { age: 7 } };
  b["1,64,0"] = { name: "wheat", props: { age: 3 } };
  b["2,64,0"] = { name: "carrots", props: { age: 7 } };
  b["3,64,0"] = { name: "carrots", props: { age: 7 } };
  // 0..3,64,1 wheat row with one empty spot (2,64,1)
  b["0,64,1"] = { name: "wheat", props: { age: 7 } }; b["1,64,1"] = { name: "wheat", props: { age: 7 } }; b["3,64,1"] = { name: "wheat", props: { age: 2 } };
  // sugar cane column of 3 on sand at x 5
  b["5,63,0"] = { name: "sand" }; b["5,64,0"] = { name: "sugar_cane" }; b["5,65,0"] = { name: "sugar_cane" }; b["5,66,0"] = { name: "sugar_cane" };
  b["5,64,2"] = { name: "sugar_cane" };   // only one tall: not ripe
  b["6,64,1"] = { name: "melon" }; b["6,64,0"] = { name: "attached_melon_stem" };
  b["6,65,2"] = { name: "jungle_log" }; b["6,65,1"] = { name: "cocoa", props: { age: 2, facing: "south" } };
  b["0,64,2"] = { name: "sweet_berry_bush", props: { age: 3 } }; b["1,64,2"] = { name: "sweet_berry_bush", props: { age: 1 } };
  return b;
};
const area = crops.box({ x: 0, y: 63, z: 0 }, { x: 6, y: 63, z: 2 });
const all = new Set(Object.keys(crops.CROPS));

test("scan: only ripe crops, stack tops, fruit, cocoa with its log, berries; empty soil gets the neighbours' crop", () => {
  const bot = fakeBot(field());
  const { jobs, seen } = crops.scan(bot, { area, enabled: all, want: () => true, layout: "same" });
  const by = t => jobs.filter(j => j.type === t).map(j => `${j.crop}@${j.pos.x},${j.pos.y},${j.pos.z}`).sort();
  assert.deepStrictEqual(by("harvest"), ["carrots@2,64,0", "carrots@3,64,0", "cocoa@6,65,1", "melon@6,64,1", "sugar_cane@5,65,0", "wheat@0,64,0", "wheat@0,64,1", "wheat@1,64,1"]);
  assert.deepStrictEqual(by("pick"), ["sweet_berries@0,64,2"]);
  // Empty farmland at 2,64,1 (wheat on both sides) and 2,64,2 / 3,64,2.
  const plant = jobs.filter(j => j.type === "plant");
  assert.strictEqual(plant.find(j => j.pos.x === 2 && j.pos.z === 1).crop, "wheat");
  assert.deepStrictEqual(jobs.find(j => j.crop === "cocoa").log, new Vec3(6, 65, 2));
  assert.deepStrictEqual(seen.wheat, { ripe: 3, growing: 2 });
});

test("scan: stock targets reached means no harvest of that crop, but planting goes on", () => {
  const bot = fakeBot(field());
  const { jobs } = crops.scan(bot, { area, enabled: new Set(["wheat", "carrots"]), want: n => n !== "carrots" });
  assert.ok(!jobs.some(j => j.crop === "carrots" && j.type === "harvest"));
  assert.ok(jobs.some(j => j.crop === "wheat" && j.type === "harvest"));
  assert.ok(!jobs.some(j => j.crop === "melon"));   // not enabled
});

test("scan: two bots split the farm into strips", () => {
  const bot = fakeBot(field());
  const a = crops.scan(bot, { area, enabled: all, want: () => true, slice: { index: 0, count: 2 } }).jobs;
  const b = crops.scan(bot, { area, enabled: all, want: () => true, slice: { index: 1, count: 2 } }).jobs;
  const full = crops.scan(bot, { area, enabled: all, want: () => true }).jobs;
  assert.strictEqual(a.length + b.length, full.length);
  assert.ok(a.every(j => j.pos.x <= 3) && b.every(j => j.pos.x >= 3));
});

test("farm settings: validation, missing, bots on one farm share it", () => {
  const c = store.validate({ corner1: "1 64 2", corner2: { x: 10, y: 64, z: 20 }, chests: "5 64 5\n6 64 5", crops: { carrots: { on: true, target: 10000 } }, destination: "chests" });
  assert.deepStrictEqual(c.corner1, { x: 1, y: 64, z: 2 });
  assert.strictEqual(c.chests.length, 2);
  assert.deepStrictEqual(c.crops.carrots, { on: true, target: 10000 });
  assert.throws(() => store.validate({ crops: { mango: { on: true } } }), /Unknown crop/);
  assert.throws(() => store.validate({ corner1: "1 2" }), /three numbers/);
  assert.throws(() => store.validate({ returnCommand: "home" }), /start with/);
  assert.match(store.missing(store.FARM_DEFAULTS), /corners/);
  assert.match(store.missing({ ...c, chests: [] }), /farm chest/);
  assert.strictEqual(store.missing(c), null);
  const rows = new Map();
  const db = { prepare: sql => ({ get: k => rows.has(k) ? { value: rows.get(k) } : undefined, run: (k, v) => rows.set(k, v) }) };
  const s = store.create(db);
  assert.strictEqual(s.farms().length, 1);
  s.setFarm(1, { corner1: "0 64 0" });
  const f2 = s.addFarm({ name: "Cane" });
  s.setBot(3, 1); s.setBot(4, 1);
  assert.deepStrictEqual(s.bots(), { 3: 1, 4: 1 });
  assert.throws(() => s.removeFarm(1), /Stop them first/);
  s.removeFarm(f2.id);
  assert.strictEqual(s.farms().length, 1);
});

test("runner: harvests ripe wheat, replants from the harvest, keeps seeds, stops at the stock target", async () => {
  const blocks = field();
  const bot = fakeBot(blocks, { at: new Vec3(1.5, 64, 0.5), inv: [{ name: "wheat_seeds", count: 3 }] });
  bot.time = { timeOfDay: 1000 };
  const setB = (p, name, props = {}) => { blocks[`${p.x},${p.y},${p.z}`] = { name, props }; };
  bot.dig = async blk => { setB(blk.position, "air"); const it = bot.inventory.slots.findIndex((s, i) => i >= 9 && !s); if (blk.name === "wheat") bot.inventory.slots[it] = { name: "wheat", count: 1, slot: it }; };
  bot.equip = async item => { bot.held = item; };
  bot.placeBlock = async (ref, face) => { const p = ref.position.plus(face); setB(p, bot.held.name === "wheat_seeds" ? "wheat" : bot.held.name === "carrot" ? "carrots" : "cocoa", { age: 0 }); bot.held.count--; if (!bot.held.count) bot.inventory.slots[bot.held.slot] = null; };
  bot.activateBlock = async () => {};
  bot.setQuickBarSlot = () => {}; bot.quickBarSlot = 0;
  bot.pathfinder = { goto: async g => { bot.entity.position = new Vec3(g.x + 0.5, 64, g.z + 0.5); }, setGoal() {}, setMovements() {} };
  bot.clearControlStates = () => {};
  const farm = store.validate({ corner1: "0 63 0", corner2: "3 63 2", crops: { wheat: { on: true, target: 3 } }, destination: "chests", chests: "9 64 9", keepSeeds: 64 });
  globalThis.TorikBotShared = {};
  const notes = [];
  const goals = { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class { constructor(x, z) { Object.assign(this, { x, z }); } } };
  const r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: t => notes.push(t), goals, napScale: 0.001 });
  r.start();
  for (let i = 0; i < 100 && r.state.status !== "stocked"; i++) await new Promise(res => setTimeout(res, 20));
  r.stop();
  assert.strictEqual(r.state.status, "stopped");
  // 3 ripe wheat harvested (target 3 counts what it carries), each replanted with a seed.
  assert.strictEqual(r.state.harvested, 3);
  assert.strictEqual(blocks["0,64,0"].name, "wheat");
  assert.strictEqual(blocks["0,64,0"].props.age, 0);
  assert.ok(notes.some(n => /stock target/.test(n)), notes.join("\n"));
  assert.ok(!blocks["2,64,0"] || blocks["2,64,0"].name === "carrots", "carrots aren't enabled: left alone");
});

test("rows: farmland crops take turns row by row along the longer side; harvests carry the row's crop", () => {
  const b = crops.box({ x: 0, y: 63, z: 0 }, { x: 9, y: 63, z: 3 });   // longer along x: rows are lines of constant z
  const row = crops.rowPlan(b, new Set(["wheat", "carrots", "potatoes", "sugar_cane"]));
  assert.deepStrictEqual([0, 1, 2, 3].map(z => row({ x: 5, y: 63, z })), ["wheat", "carrots", "potatoes", "wheat"]);
  assert.strictEqual(row({ x: 0, y: 63, z: 1 }), row({ x: 9, y: 63, z: 1 }));
  assert.strictEqual(crops.rowPlan(b, new Set(["wheat"]), "z")({ x: 3, y: 63, z: 2 }), "wheat");
  const bot = fakeBot(field());
  const { jobs } = crops.scan(bot, { area, enabled: new Set(["wheat", "carrots"]), want: () => true });
  // area is longer along x, so the row is z: z 0 = wheat, z 1 = carrots.
  assert.strictEqual(jobs.find(j => j.type === "harvest" && j.pos.x === 2 && j.pos.z === 0).replant, "wheat");
  assert.strictEqual(jobs.find(j => j.type === "harvest" && j.pos.x === 0 && j.pos.z === 1).replant, "carrots");
  const p = jobs.find(j => j.type === "plant" && j.pos.x === 2 && j.pos.z === 1);
  assert.strictEqual(p.crop, "carrots"); assert.deepStrictEqual(p.alts, ["wheat"]);
});

test("runner: with no seeds at all it still harvests what's ripe (sugar cane too) and plants from the harvest", async () => {
  const blocks = {};
  for (let x = 0; x < 8; x++) for (let z = 0; z < 8; z++) blocks[`${x},63,${z}`] = { name: "farmland" };   // lots of empty soil near the bot
  blocks["7,64,7"] = { name: "wheat", props: { age: 7 } };
  blocks["9,63,0"] = { name: "sand" }; blocks["9,64,0"] = { name: "sugar_cane" }; blocks["9,65,0"] = { name: "sugar_cane" };
  const bot = fakeBot(blocks, { at: new Vec3(0.5, 64, 0.5), inv: [] });
  bot.time = { timeOfDay: 1000 };
  const setB = (p, name, props = {}) => { blocks[`${p.x},${p.y},${p.z}`] = { name, props }; };
  const give = (name, count) => { const it = bot.inventory.slots.findIndex((s, i) => i >= 9 && !s); bot.inventory.slots[it] = { name, count, slot: it }; };
  bot.dig = async blk => { setB(blk.position, "air"); if (blk.name === "wheat") { give("wheat", 1); give("wheat_seeds", 2); } if (blk.name === "sugar_cane") give("sugar_cane", 1); };
  bot.equip = async item => { bot.held = item; };
  bot.placeBlock = async (ref, face) => { setB(ref.position.plus(face), "wheat", { age: 0 }); bot.held.count--; if (!bot.held.count) bot.inventory.slots[bot.held.slot] = null; };
  bot.activateBlock = async () => {};
  bot.setQuickBarSlot = () => {}; bot.quickBarSlot = 0;
  bot.pathfinder = { goto: async g => { bot.entity.position = new Vec3(g.x + 0.5, 64, g.z + 0.5); }, setGoal() {}, setMovements() {} };
  bot.clearControlStates = () => {};
  const farm = store.validate({ corner1: "0 63 0", corner2: "9 63 7", crops: { wheat: { on: true }, sugar_cane: { on: true } }, destination: "chests", chests: "20 64 20" });
  globalThis.TorikBotShared = {};
  const goals = { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class { constructor(x, z) { Object.assign(this, { x, z }); } } };
  const r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: () => {}, goals, napScale: 0.001 });
  r.start();
  for (let i = 0; i < 150 && !(r.state.harvested >= 2 && r.state.planted >= 2); i++) await new Promise(res => setTimeout(res, 20));
  r.stop();
  assert.strictEqual(r.state.harvested, 2, "the ripe wheat and the sugar cane");
  assert.strictEqual(blocks["9,64,0"].name, "sugar_cane", "the bottom cane stays");
  assert.ok(r.state.planted >= 2, `planted ${r.state.planted} from the harvested seeds`);
});

test("night: leaves the farm (home) and does no farming", async () => {
  const blocks = field();
  const bot = fakeBot(blocks, { at: new Vec3(1.5, 64, 0.5), inv: [{ name: "wheat_seeds", count: 3 }] });
  bot.time = { timeOfDay: 12000 };
  let digs = 0; bot.dig = async () => { digs++; };
  bot.chat = m => { if (m === "/home") bot.entity.position = new Vec3(100.5, 64, 100.5); };
  bot.entity.onGround = true; bot.entity.velocity = new Vec3(0, 0, 0);
  bot.clearControlStates = () => {}; bot.setControlState = () => {};
  bot.pathfinder = { goto: async () => {}, setGoal() {}, setMovements() {} };
  const farm = store.validate({ corner1: "0 63 0", corner2: "6 63 2", crops: { wheat: { on: true } }, farmAtNight: false, destination: "chests", chests: "20 64 20" });
  globalThis.TorikBotShared = {};
  const goals = { GoalNear: class {} };
  const r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: () => {}, goals, napScale: 0.001 });
  r.start();
  for (let i = 0; i < 300 && !(r.state.status === "night" && bot.entity.position.x > 50); i++) await new Promise(res => setTimeout(res, 20));
  r.stop();
  assert.ok(bot.entity.position.x > 50, "went home");
  assert.strictEqual(digs, 0);
});

test("clock (1.1.3): a missing clock or one that disagrees with most other bots is not trusted", () => {
  const clock = require("../src/clock");
  const mk = t => { const b = new EventEmitter(); b.entity = {}; b.game = { dimension: "overworld" }; b.time = { timeOfDay: t }; return b; };
  const a = mk(null), b = mk(2000), c = mk(2100);
  clock.watch(901, a); clock.watch(902, b); clock.watch(903, c);
  assert.strictEqual(clock.read(901).ok, false, "no time yet");
  a.time.timeOfDay = 2050; assert.ok(clock.read(901).ok);
  a.time.timeOfDay = 18000; let r = clock.read(901); assert.strictEqual(r.ok, false); assert.match(r.why, /disagrees with 2 of 2/);
  a.time.timeOfDay = 2050; a.time.serverSynced = false; assert.match(clock.read(901).why, /tied to the server/);
  a.time.serverSynced = true; a.time.syncedAt = Date.now() - 9000; assert.match(clock.read(901).why, /no time packet for 9s/);
  a.time.syncedAt = Date.now(); assert.ok(clock.read(901).ok);
  a.game.dimension = "the_end"; a.time = { timeOfDay: 0, serverSynced: false }; r = clock.read(901); assert.ok(r.ok, "no nights in the End"); assert.strictEqual(r.time, 6000); a.game.dimension = "overworld"; a.time = { timeOfDay: 2050 };
  assert.strictEqual(clock.apart(23800, 100), 300);
  for (const x of [a, b, c]) x.emit("end");
  assert.strictEqual(clock._bots.size, 0);
});

// Night falls in the middle of a harvest pass: the night watch stops the walk (or the dig) in
// progress and the bot goes home, without waiting for the pass to end.
for (const stuck of ["walk", "dig"]) test(`night watch (1.1.3): night falling mid-${stuck} stops it and sends the bot home`, async () => {
  const blocks = field();
  const W = stuck === "walk" ? 14 : 4;   // walk: a long farm, the far end out of reach
  for (let x = 0; x < W; x++) for (let z = 0; z < 3; z++) { blocks[`${x},63,${z}`] = { name: "farmland" }; blocks[`${x},64,${z}`] = { name: "wheat", props: { age: 7 } }; }
  const bot = fakeBot(blocks, { at: new Vec3(1.5, 64, 0.5), inv: [{ name: "wheat_seeds", count: 3 }] });
  const time = { time: 1000, ok: true, why: "" };
  let digs = 0, hung = 0, release = null, digsAtNight = null;
  bot.dig = async blk => { digs++; blocks[`${blk.position.x},${blk.position.y},${blk.position.z}`] = { name: "air" }; if (stuck === "dig") { hung++; await new Promise((res, rej) => { release = () => rej(new Error("Digging aborted")); }); } };
  bot.stopDigging = () => { if (release) release(); };
  bot.equip = async () => {}; bot.placeBlock = async () => {}; bot.activateBlock = async () => {};
  bot.setQuickBarSlot = () => {}; bot.quickBarSlot = 0;
  bot.chat = m => { if (m === "/home") bot.entity.position = new Vec3(100.5, 64, 100.5); };
  bot.entity.onGround = true; bot.entity.velocity = new Vec3(0, 0, 0);
  bot.clearControlStates = () => {}; bot.setControlState = () => {};
  // Walking never arrives on its own in the "walk" case (a long walk across the farm).
  bot.pathfinder = { goto: g => stuck === "walk" ? (hung++, new Promise(() => {})) : (bot.entity.position = new Vec3(g.x + 0.5, 64, g.z + 0.5), Promise.resolve()), setGoal() {}, setMovements() {} };
  const farm = store.validate({ corner1: "0 63 0", corner2: `${W - 1} 63 2`, crops: { wheat: { on: true } }, farmAtNight: false, destination: "chests", chests: "20 64 20" });
  globalThis.TorikBotShared = {};
  const goals = { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class { constructor(x, z) { Object.assign(this, { x, z }); } } };
  const logs = [];
  const r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: () => {}, goals, napScale: 0.001, watchMs: 10,
    clock: () => ({ ...time }), log: (l, m) => logs.push(m) });
  r.start();
  try {
  for (let i = 0; i < 100 && !hung; i++) await new Promise(res => setTimeout(res, 10));
  assert.ok(hung, `the bot is busy mid-pass: ${JSON.stringify(r.state)} ${logs.join(" | ")}`);
  time.time = 12500;   // nightfall
  digsAtNight = digs;
  for (let i = 0; i < 300 && !(bot.entity.position.x > 50 && logs.some(m => /left the farm/.test(m))); i++) await new Promise(res => setTimeout(res, 10));
  r.stop();
  } finally { r.stop(); }
  assert.ok(bot.entity.position.x > 50, `went home; logs:\n${logs.join("\n")}`);
  assert.ok(logs.some(m => /night time \(game time 12500\): stopping work/.test(m)), logs.join("\n"));
  assert.ok(logs.some(m => /left the farm at game time 12500/.test(m)), logs.join("\n"));
  assert.strictEqual(digs, digsAtNight, "no more digging after nightfall");
});

test("night (1.1.3): an untrusted clock or a mob at the farm counts as night", async () => {
  for (const kind of ["clock", "mob"]) {
    const bot = fakeBot(field(), { at: new Vec3(1.5, 64, 0.5) });
    let digs = 0; bot.dig = async () => { digs++; };
    bot.chat = m => { if (m === "/home") bot.entity.position = new Vec3(100.5, 64, 100.5); };
    bot.entity.onGround = true; bot.entity.velocity = new Vec3(0, 0, 0);
    bot.clearControlStates = () => {}; bot.setControlState = () => {};
    bot.pathfinder = { goto: async () => {}, setGoal() {}, setMovements() {} };
    if (kind === "mob") bot.entities = { 7: { name: "zombie", position: new Vec3(2, 64, 1) } };
    const farm = store.validate({ corner1: "0 63 0", corner2: "3 63 2", crops: { wheat: { on: true } }, farmAtNight: false, destination: "chests", chests: "20 64 20" });
    globalThis.TorikBotShared = {};
    const r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: () => {}, goals: { GoalNear: class {} }, napScale: 0.001, watchMs: 10,
      clock: () => kind === "clock" ? { time: 3000, ok: false, why: "no time packet for 300s" } : { time: 3000, ok: true, why: "" } });
    r.start();
    for (let i = 0; i < 300 && !(r.state.status === "night" && bot.entity.position.x > 50); i++) await new Promise(res => setTimeout(res, 10));
    r.stop();
    assert.ok(bot.entity.position.x > 50, `${kind}: went home`);
    assert.strictEqual(digs, 0, kind);
    assert.match(r.view().nightWhy, kind === "clock" ? /can't be trusted/ : /zombie/);
  }
});

test("own-farm exemption (1.1.5): same bounds as before, farm settings read at most once a second", () => {
  let reads = 0;
  const farm = store.validate({ corner1: "0 63 0", corner2: "9 63 4", crops: { wheat: { on: true } }, destination: "chests", chests: "20 64 20" });
  const bot = fakeBot({});
  const r = createRunner({ bot, id: 1, farm: () => { reads++; return farm; }, online: () => true, notify: () => {}, goals: {} });
  const m = { exclusionAreasStep: [() => 60] };
  r._exempt(m);
  const cost = (x, y, z) => m.exclusionAreasStep[0]({ position: new Vec3(x, y, z) });
  const a = crops.box(farm.corner1, farm.corner2);
  // Inside the farm padded by 3 (y: 4 below, 7 above): free; one block further: the zone's cost.
  assert.strictEqual(cost(a.lo.x - 3, a.lo.y, a.lo.z), 0);
  assert.strictEqual(cost(a.hi.x + 3, a.hi.y + 7, a.hi.z + 3), 0);
  assert.strictEqual(cost(a.lo.x - 4, a.lo.y, a.lo.z), 60);
  assert.strictEqual(cost(a.lo.x, a.lo.y - 5, a.lo.z), 60);
  assert.strictEqual(cost(a.lo.x, a.hi.y + 8, a.hi.z + 4), 60);
  assert.strictEqual(m.exclusionAreasStep[0]({}), 60, "a block without a position goes to the zone");
  for (let i = 0; i < 5000; i++) cost(i % 20, 63, 2);
  assert.strictEqual(reads, 1, "one settings read for thousands of blocks");
  r._exempt(m); assert.strictEqual(m.exclusionAreasStep.length, 1, "wrapped once");
});

test("runner: a guard walks to the field, however far, and only stays there; pushed away it goes back", async () => {
  const blocks = {}; for (let x = 0; x < 6; x++) { blocks[`${x},63,0`] = { name: "farmland" }; blocks[`${x},64,0`] = { name: "wheat", props: { age: 7 } }; }
  const bot = fakeBot(blocks, { at: new Vec3(130.5, 64, 0.5) }), heard = new Map(), walks = []; let dug = 0; bot.time = { timeOfDay: 1000 }; bot.dig = async () => { dug++; };
  bot.on = (e, f) => heard.set(e, f); bot.removeListener = (e, f) => { if (heard.get(e) === f) heard.delete(e); }; bot.world = { getColumn: x => Math.abs(x * 16 + 8 - bot.entity.position.x) < 112 ? {} : null }; bot.clearControlStates = () => {};
  // Nothing is shown further than 112 blocks off, and there the pathfinder ends.
  bot.pathfinder = { goto: async g => { walks.push(g.x); if (bot.entity.position.x - g.x > 112) { heard.get("path_update")({ status: "noPath", path: [{ x: 40.5, y: 64, z: 0.5 }] }); throw new Error("No path to the goal!"); } bot.entity.position = new Vec3(g.x + 0.5, 64, (g.z ?? 0) + 0.5); }, setGoal() {}, setMovements() {} };
  const farm = store.validate({ corner1: "0 63 0", corner2: "5 63 0", crops: { wheat: { on: true } }, destination: "chests", chests: "20 64 20" }); globalThis.TorikBotShared = {};
  const goals = { GoalNear: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNearXZ: class { constructor(x, z) { Object.assign(this, { x, z }); } } };
  const ends = [], r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: () => {}, goals, napScale: 0.001, guard: true, once: x => ends.push(x) }); r.start(); const until = async f => { for (let i = 0; i < 100 && !f(); i++) await new Promise(res => setTimeout(res, 10)); return f(); };
  try { assert.ok(await until(() => /stays at the field/.test(r.view().detail)), JSON.stringify([r.view().detail, walks])); assert.ok(bot.entity.position.x < 8); assert.ok(walks.includes(40)); assert.equal(dug, 0); assert.deepEqual(ends, []);
    bot.entity.position = new Vec3(60.5, 64, 0.5); assert.ok(await until(() => bot.entity.position.x < 8)); assert.equal(dug, 0); } finally { r.stop(); }
});
test("runner: a shift that finds no way from where the bot stands starts afresh from its home, once", async () => {
  const blocks = {}; for (let x = 0; x < 20; x++) { blocks[`${x},63,0`] = { name: "farmland" }; blocks[`${x},64,0`] = { name: "wheat", props: { age: 7 } }; }
  for (const helps of [true, false]) {
    const bot = fakeBot({ ...blocks }, { at: new Vec3(8.5, 68, 8.5) }), T = require("../../../core/src/shared/teleport"), was = T.teleportStill, sent = [], walks = []; bot.time = { timeOfDay: 1000 }; bot.clearControlStates = () => {}; bot.world = { getColumn: () => ({}) };
    T.teleportStill = async (b, cmd) => { sent.push(cmd); b.entity.position = new Vec3(helps ? 8.5 : 9.5, helps ? 64 : 68, 6.5); return true; };
    bot.pathfinder = { goto: async g => { walks.push(g.x); if (bot.entity.position.y > 66) throw new Error("No path to the goal!"); bot.entity.position = new Vec3(g.x + 0.5, 64, (g.z ?? 0) + 0.5); }, setGoal() {}, setMovements() {} };
    const farm = { ...store.validate({ corner1: "0 63 0", corner2: "19 63 0", crops: { wheat: { on: true } }, destination: "chests", chests: "20 64 20" }), returnCommand: "/home", idleSeconds: 0, returnWaitSeconds: 0 }; globalThis.TorikBotShared = {}; const G = class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } };
    const ends = [], r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: () => {}, goals: { GoalNear: G }, napScale: 0.001, once: x => ends.push(x) }); let dug = 0; bot.dig = async b => { dug++; if (b?.position) delete blocks[`${b.position.x},${b.position.y},${b.position.z}`]; };
    try { r.start(); for (let i = 0; i < 300 && !(helps ? dug : ends.length); i++) await new Promise(res => setTimeout(res, 10)); assert.deepEqual(sent, ["/home"]); if (helps) assert.ok(dug > 0); else { assert.equal(dug, 0); assert.equal(ends[0].ok, false); assert.ok(walks.length <= 33, `${walks.length} walks`); } } finally { r.stop(); T.teleportStill = was; }
  }
});
test("runner: where a building plan says what grows, no other crop is sown for want of it", async () => {
  for (const [planned, has, want] of [[true, "carrot", "air"], [true, "potato", "potatoes"], [false, "carrot", "carrots"]]) {
    const blocks = { "0,63,0": { name: "farmland" }, "0,64,0": { name: "carrots", props: { age: 7 } } }, bot = fakeBot(blocks, { at: new Vec3(1.5, 64, 0.5), inv: [{ name: has, count: 5 }] }), farm = { ...store.validate({ corner1: "0 63 0", corner2: "0 63 0", crops: { carrots: { on: true }, potatoes: { on: true } }, destination: "chests", chests: "9 64 9" }), plan: () => planned ? "potatoes" : null };
    bot.time = { timeOfDay: 1000 }; bot.clearControlStates = () => {}; bot.setQuickBarSlot = () => {}; bot.quickBarSlot = 0; bot.pathfinder = { goto: async () => {}, setGoal() {}, setMovements() {} };
    const setB = (p, name, props = {}) => { blocks[`${p.x},${p.y},${p.z}`] = { name, props }; }; bot.dig = async b => setB(b.position, "air"); bot.equip = async i => { bot.held = i; }; bot.placeBlock = async (ref, face) => setB(ref.position.plus(face), bot.held.name === "carrot" ? "carrots" : "potatoes", { age: 0 });
    const goals = { GoalNear: class {} }, r = createRunner({ bot, id: 1, farm: () => farm, online: () => true, notify: () => {}, goals, napScale: 0.001 }); globalThis.TorikBotShared = {}; r.start(); for (let i = 0; i < 40 && !r.state.harvested; i++) await new Promise(res => setTimeout(res, 10)); await new Promise(res => setTimeout(res, 150)); r.stop();
    assert.equal(r.state.harvested, 1); assert.equal(blocks["0,64,0"].name, want, `${planned} ${has}`);
  }
});
