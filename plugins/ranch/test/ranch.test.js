const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const A = require("../src/animals");
const store = require("../src/store");
const { createRunner } = require("../src/runner");
const registry = require("minecraft-data")("26.1");   // the protocol version the bots speak

const META = n => registry.entitiesByName[n].metadataKeys;
class GoalNear { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }
const goals = { GoalNear, GoalBlock: class extends GoalNear { constructor(x, y, z) { super(x, y, z, 0); } } };
const blade = (looting = 0, fire = 2, name = "iron_sword") => ({ name, count: 1, stackSize: 1, enchants: [...(fire ? [{ name: "fire_aspect", lvl: fire }] : []), ...(looting ? [{ name: "looting", lvl: looting }] : [])] });
const HOME = new Vec3(100.5, 64, 0.5);

// A pen with corners (1,64,1) - (8,64,8), a fence around it and a gate at (4,64,0) facing south.
// The pathfinder can't pass the fence; only a straight walk through the open gate gets in.
function world({ at = new Vec3(4.5, 64, -5.5), inv = [], time = 1000 } = {}) {
  const bot = new EventEmitter(); let ids = 10, look = null;
  const w = { bot, gate: false, gateLog: [], escapes: 0, bites: [], meals: [], hits: [], swings: [], stock: {}, trips: [], notes: [], chat: [], overrides: new Map(), babies: 0 };
  const area = A.box({ x: 1, y: 64, z: 1 }, { x: 8, y: 64, z: 8 }), isIn = p => area.inside(p);
  bot.registry = registry; bot.username = "Tester"; bot.quickBarSlot = 0;
  bot.entity = { id: 1, position: at.clone(), eyeHeight: 1.62, velocity: { x: 0, y: 0, z: 0 }, onGround: true };
  bot.entities = { 1: bot.entity }; bot.time = { timeOfDay: time };
  const slots = new Array(46).fill(null);
  const put = it => { const s = slots.findIndex((x, i) => i >= 9 && i < 45 && x?.name === it.name && x.count + it.count <= (it.stackSize || 64)); if (s >= 0) { slots[s].count += it.count; return; } const f = slots.findIndex((x, i) => i >= 9 && i < 45 && !x); slots[f] = { stackSize: 64, type: 1, ...it, slot: f }; };
  inv.forEach(put); w.put = put;
  bot.inventory = { slots, items: () => slots.filter(Boolean), emptySlotCount: () => slots.slice(9, 45).filter(x => !x).length };
  Object.defineProperty(bot, "heldItem", { get: () => slots[36 + bot.quickBarSlot] });
  bot.setQuickBarSlot = i => { bot.quickBarSlot = i; };
  bot.equip = async it => { const s = slots.indexOf(it), h = 36 + bot.quickBarSlot; if (s < 0) throw new Error("gone"); [slots[s], slots[h]] = [slots[h], slots[s]]; for (const k of [s, h]) if (slots[k]) slots[k].slot = k; };
  const take = n => { const h = bot.heldItem; h.count -= n; if (!h.count) slots[h.slot] = null; };
  bot.blockAt = p => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), border = y === 64 && x >= 0 && x <= 9 && z >= 0 && z <= 9 && (x === 0 || x === 9 || z === 0 || z === 9);
    const name = y < 64 ? "grass_block" : x === 4 && y === 64 && z === 0 ? "oak_fence_gate" : border ? "oak_fence" : "air";
    return { name, position: new Vec3(x, y, z), boundingBox: name === "air" || (name === "oak_fence_gate" && w.gate) ? "empty" : "block", getProperties: () => name === "oak_fence_gate" ? { open: w.gate, facing: "south" } : {} };
  };
  bot.activateBlock = async b => { if (b.name === "oak_fence_gate") { w.gate = !w.gate; w.gateLog.push(w.gate); if (w.gate) w.heldAtGate = bot.heldItem?.name || null; } };
  bot.lookAt = async p => { look = p; };
  bot.setControlState = (k, on) => { if (k !== "forward" || !on || !look) return; const p = bot.entity.position, d = new Vec3(look.x - p.x, 0, look.z - p.z), n = p.plus(d.scaled(Math.min(1, 0.6 / (d.norm() || 1)))); const b = bot.blockAt(n); if (b.boundingBox === "empty") bot.entity.position = n; };
  bot.clearControlStates = () => {};
  bot.pathfinder = { setGoal() {}, setMovements() {}, goto: async g => {
    await new Promise(r => setTimeout(r, 1));
    const to = new Vec3(g.x + .5, g.y, g.z + .5), from = bot.entity.position;
    if (isIn(to) !== isIn(from)) { if (g.r) return; throw new Error("No path to the goal!"); }
    bot.entity.position = to;
    for (const e of Object.values(bot.entities)) if (e.name === "item" && e.position.distanceTo(to) < 1.6) { put({ ...e.item }); delete bot.entities[e.id]; }
  } };
  const setMeta = (e, k, v) => { e.metadata[META(e.name).indexOf(k)] = v; };
  w.mob = (name, x, z, meta = {}) => { const info = registry.entitiesByName[name], e = { id: ++ids, name, type: info.type, width: info.width, height: info.height, position: new Vec3(x, 64, z), metadata: [], isValid: true, hp: 10 }; for (const [k, v] of Object.entries(meta)) setMeta(e, k, v); bot.entities[e.id] = e; return e; };
  w.drop = (item, p) => { const id = ++ids; bot.entities[id] = { id, name: "item", position: p.clone(), item, getDroppedItem: () => item }; };
  const reachOk = e => { const d = e.position.distanceTo(bot.entity.position); assert.ok(d < 4.5, `reached ${d.toFixed(1)} blocks`); };
  bot.activateEntity = async e => {
    reachOk(e); const held = bot.heldItem?.name;
    if (e.name === "sheep" && held === "shears" && A.hasWool(bot, e)) { setMeta(e, "wool", 0x10); w.drop({ name: "white_wool", count: 2, type: 1, stackSize: 64 }, e.position); return; }
    if (A.ANIMALS[e.name]?.feed.includes(held) && A.ageOf(bot, e) === "baby" && !e.sated) { take(1); w.meals.push({ id: e.id, name: e.name, held }); w.onMeal?.(e); return; }
    if (!A.ANIMALS[e.name]?.feed.includes(held) || A.ageOf(bot, e) !== "adult" || e.bred) return;
    take(1); e.bred = true; w.bites.push(e.id);
    if (w.bites.length % 2 === 0) { w.babies++; w.mob(e.name, e.position.x, e.position.z, { baby: true }); }
  };
  bot.swingArm = () => w.swings.push(Date.now());
  bot.attack = e => {
    reachOk(e); assert.ok(bot.entities[e.id], "hit something that's gone");
    w.hits.push({ id: e.id, name: e.name, baby: A.ageOf(bot, e) !== "adult", in: isIn(e.position), held: bot.heldItem?.name || null, looting: bot.heldItem?.enchants?.find(x => x.name === "looting")?.lvl || 0, fire: !!bot.heldItem?.enchants?.some(x => x.name === "fire_aspect"), swung: Date.now() - w.swings.at(-1), swings: w.swings.length });
    e.hp -= 9; if (e.hp > 0) return;
    e.isValid = false; delete bot.entities[e.id];
    if (e.name === "cow") { w.drop({ name: "cooked_beef", count: 2, type: 1, stackSize: 64 }, e.position); w.drop({ name: "leather", count: 1, type: 1, stackSize: 64 }, e.position); }
  };
  bot.chat = m => { w.chat.push(m); if (m === "/home") setTimeout(() => { bot.entity.position = HOME.clone(); }, 20); };
  // Drop inventory and storage as the ranch sees them.
  const shared = w.shared = {
    combat: { nameOf: (b, e) => { const n = e.metadata[META(e.name).indexOf("custom_name")]; return n || ""; }, setOverride: (id, o, v) => w.overrides.set(o, v), clearOverride: (id, o) => w.overrides.delete(o) },
    storage: { totals: n => w.stock[n] || 0, stock: n => w.stock[n] || 0, sources: () => [], reportContents() {} },
    homeDump: { supportsDump: true, run: async (id, b, reason, { dump }) => { bot.entity.position = HOME.clone(); let n = 0; for (const it of bot.inventory.items()) if (dump(it, it.slot)) { w.stock[it.name] = (w.stock[it.name] || 0) + it.count; n += it.count; slots[it.slot] = null; } w.trips.push({ reason, n }); return { stored: n, left: 0, message: `put ${n} in` }; } }
  };
  w.run = (settings, extra = {}) => {
    const pen = store.validate({ corner1: "1 64 1", corner2: "8 64 8", gate: "4 64 0", idleSeconds: 5, chunkMax: 100, protectNames: "Rex", ...settings });
    const r = createRunner({ bot, id: 1, pen: () => pen, online: () => true, notify: (t, k) => w.notes.push(`${k}: ${t}`), log: (l, m) => w.notes.push(`${l}: ${m}`), goals, shared: () => shared, napScale: 0.01, watchMs: 10, ...extra });
    r.pen = pen; return r;
  };
  return w;
}
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) return false; await new Promise(r => setTimeout(r, 10)); } return true; };
const cow = o => ({ animals: { cow: { on: true, keep: 2, max: 4, ...o } } });
// 2.5 blocks apart: no cow stands where a sweep from hitting another could reach it.
const herd = (w, n) => Array.from({ length: n }, (_, i) => w.mob("cow", 1.25 + (i % 4) * 2.5, 3.75 + Math.floor(i / 4) * 2.5));

test("animals: every name is a real 26.1 mob, item or feed, and ages can be read for all of them", () => {
  for (const [n, a] of Object.entries(A.ANIMALS)) {
    assert.ok(META(n).includes("baby"), `${n} has no baby flag`);
    for (const i of [...a.feed, ...Object.values(a.products).flatMap(p => p.items)]) assert.ok(registry.itemsByName[i], i);
  }
  assert.ok(META("sheep").includes("wool"));
});

test("census: only listed animals inside the pen; babies, protected and unreadable ones are set apart", () => {
  const w = world();
  w.mob("cow", 3.5, 3.5); w.mob("cow", 4.5, 3.5, { baby: true }); w.mob("cow", 5.5, 3.5, { custom_name: "Rex" }); w.mob("cow", 5.5, 4.5, { custom_name: "Cow" });
  w.mob("cow", 12.5, 3.5); w.mob("armadillo", 3.5, 4.5); w.mob("villager", 3.5, 5.5); w.mob("cow", 6.5, 3.5, { baby: 7 });
  const area = A.box({ x: 8, y: 64, z: 8 }, { x: 1, y: 64, z: 1 }), nameOf = w.shared.combat.nameOf;
  const c = A.census(w.bot, area, { protect: ["rex"], nameOf });
  assert.deepStrictEqual(Object.keys(c), ["cow"]);
  assert.deepStrictEqual([c.cow.adults.length, c.cow.babies.length, c.cow.unknown.length], [2, 1, 2]);
  // No way to read name tags: every tagged animal is left alone.
  assert.strictEqual(A.census(w.bot, area, { protect: ["rex"] }).cow.adults.length, 1);
  w.mob("horse", 3.5, 6.5, { flags: 0x02 }); w.mob("horse", 4.5, 6.5);   // a tamed one is somebody's
  const h = A.census(w.bot, area).horse; assert.deepStrictEqual([h.adults.length, h.unknown.length], [1, 1]);
});

test("plan: breeds up to the limit, kills only over the breeding stock, and stops at the stock targets", () => {
  const cfg = { ...store.ANIMAL_DEFAULTS, on: true, keep: 10, max: 30, targets: { beef: 100 } };
  const have = n => () => n;
  assert.deepStrictEqual(A.plan("cow", cfg, { adults: 14, babies: 6 }, have(0)), { breed: 10, keep: 10, kill: 4, shear: false, full: false, wantKill: true });
  assert.strictEqual(A.plan("cow", cfg, { adults: 10, babies: 0 }, have(0)).kill, 0);
  assert.strictEqual(A.plan("cow", cfg, { adults: 1, babies: 0 }, have(0)).breed, 0);
  const done = A.plan("cow", cfg, { adults: 14, babies: 6 }, have(100));
  assert.deepStrictEqual([done.breed, done.kill], [0, 0]);
  assert.strictEqual(A.plan("cow", cfg, { adults: 6, babies: 0 }, have(100)).breed, 4);   // still grows to the breeding stock
  // Two targets: goes on until both are met. None: no limit.
  const two = { ...cfg, targets: { beef: 100, leather: 50 } };
  assert.ok(A.wanted("cow", two, "kill", items => items[0] === "beef" ? 100 : 10));
  assert.ok(A.wanted("cow", { ...cfg, targets: {} }, "kill", have(1e9)));
});

test("chunk limit: 8 by default, everything in the chunk counts, and calves are never bred past it", async () => {
  assert.strictEqual(store.validate({}).chunkMax, 8);
  assert.throws(() => store.validate({ chunkMax: 1 }), /per chunk/);
  const w = world({ inv: [{ name: "wheat", count: 40 }, blade(3)] });
  herd(w, 4); w.mob("cat", 14.5, 14.5); w.mob("chicken", 12.5, 2.5, { baby: true }); w.mob("cow", 20.5, 3.5);   // the last one is in the next chunk
  const r = w.run({ ...cow({ keep: 4, max: 30 }), chunkMax: 8 });
  let most = 0; const t = setInterval(() => { most = Math.max(most, A.inChunk(w.bot, "0,0")); }, 2);
  r.start();
  assert.ok(await until(() => r.state.status === "waiting" && r.state.bred), w.notes.join("\n"));
  await new Promise(res => setTimeout(res, 300));
  r.stop(); clearInterval(t);
  assert.ok(most >= 7 && most <= 8, `${most} in the chunk`);
  // A breeding stock as big as the limit still leaves room for calves.
  const cfg = { ...store.ANIMAL_DEFAULTS, on: true, keep: 10 };
  const p = A.plan("cow", cfg, { adults: 8, babies: 0 }, () => 0, 0, 0);
  assert.deepStrictEqual([p.breed, p.keep, p.kill], [0, 6, 2]);
  assert.strictEqual(A.plan("cow", cfg, { adults: 2, babies: 0 }, () => 0, 0, 6).breed, 6);
});

test("settings: validation, what's missing, pens and bots are remembered", () => {
  assert.throws(() => store.validate({ corner1: "1 2" }), /three numbers/);
  assert.throws(() => store.validate({ animals: { armadillo: { on: true } } }), /Unknown animal/);
  assert.throws(() => store.validate({ animals: { constructor: { on: true } } }), /Unknown animal/);
  assert.throws(() => store.validate({ animals: { cow: { keep: 40, max: 20 } } }), /can't be below/);
  assert.throws(() => store.validate({ animals: { cow: { keep: 0 } } }), /breeding stock/);
  assert.match(store.missing(store.PEN_DEFAULTS), /corners/);
  assert.match(store.missing(store.validate({ corner1: "1 64 1", corner2: "2 64 2" })), /Tick/);
  const rows = new Map(), db = { prepare: () => ({ get: k => rows.has(k) ? { value: rows.get(k) } : undefined, run: (k, v) => rows.set(k, v) }) };
  const s = store.create(db);
  s.setPen(1, { animals: { cow: { on: true, targets: { beef: 5000 } } } });
  s.setPen(1, { animals: { cow: { keep: 6 } } });
  s.setBot(3, 1);
  const again = store.create(db);   // after a restart
  assert.deepStrictEqual(again.pen(1).animals.cow, { on: true, keep: 6, max: 30, breed: true, kill: true, shear: true, feedYoung: false, targets: { beef: 5000 } });
  assert.deepStrictEqual(again.bots(), { 3: 1 });
  assert.throws(() => again.removePen(1), /Stop them first/);
});

test("gate: goes in through it, shuts it behind, and never holds feed there", async () => {
  const w = world({ inv: [{ name: "wheat", count: 20 }] });
  await w.bot.equip(w.bot.inventory.items()[0]);
  herd(w, 2);
  const r = w.run(cow({ kill: false, max: 2 }));
  r.start();
  assert.ok(await until(() => r.state.status === "waiting"), w.notes.join("\n"));
  r.stop();
  assert.deepStrictEqual(w.gateLog, [true, false]);
  assert.notStrictEqual(w.heldAtGate, "wheat");
  assert.ok(w.bot.entity.position.z > 1);
});

test("breeds pairs up to the limit, kills down to the breeding stock with the best sword, picks up and delivers", async () => {
  const w = world({ inv: [{ name: "wheat", count: 20 }, { name: "iron_axe", count: 1, stackSize: 1 }, blade(1), blade(4), blade(9, 0)] });
  herd(w, 6); const calf = w.mob("cow", 7.5, 7.5, { baby: true }), pet = w.mob("cow", 7.5, 5.5, { custom_name: "Rex" }), out = w.mob("cow", 12.5, 3.5), dillo = w.mob("armadillo", 4.5, 4.5);
  const r = w.run({ ...cow({ keep: 4, max: 10 }), deliverIdleAt: 1 });
  r.start();
  assert.ok(await until(() => w.trips.length), w.notes.join("\n"));
  const over = w.overrides.get("ranch");
  r.stop();
  assert.ok(w.babies >= 2, "bred");
  assert.ok(Object.values(w.bot.entities).filter(e => e.name === "cow" && e !== out).length <= 10);
  assert.strictEqual(r.state.killed, 2);               // 6 grown down to 4
  for (const e of [calf, pet, out, dillo]) assert.ok(w.bot.entities[e.id], `${e.name} is still there`);
  assert.ok(w.hits.every(h => h.name === "cow" && !h.baby && h.in && h.fire && h.looting === 4), JSON.stringify(w.hits));
  assert.deepStrictEqual([w.stock.cooked_beef, w.stock.leather, w.stock.wheat], [4, 2, undefined]);
  assert.deepStrictEqual(over, { auraAnimals: false, auraNeutral: false, auraNoSweep: true });
  assert.ok(!w.overrides.has("ranch"), "the Kill Aura override goes when it stops");
});

test("a stock target that is met stops the killing", async () => {
  const w = world({ inv: [blade(3)] }); w.stock.leather = 500; herd(w, 6);
  const r = w.run(cow({ keep: 2, max: 6, targets: { leather: 500 } }));
  r.start();
  assert.ok(await until(() => r.state.status === "waiting"), w.notes.join("\n"));
  r.stop();
  assert.strictEqual(w.hits.length, 0);
  assert.match(r.state.notes.join(), /stock target/);
});

test("a food request kills for meat with the leather target met, and stops when it is filled", async () => {
  const w = world({ inv: [blade(3)] }); w.stock.leather = 500; herd(w, 8);
  let need = 3;
  const r = w.run(cow({ keep: 2, max: 8, breed: false, targets: { leather: 500 } }), { foodNeed: () => need, onFood: n => { need = Math.max(0, need - n); } });
  r.start();
  assert.ok(await until(() => w.trips.length && r.state.status === "waiting"), w.notes.join("\n"));
  r.stop();
  assert.strictEqual(r.state.killed, 2);   // 2 beef each, 3 asked for
  assert.strictEqual(w.stock.cooked_beef, 4);
  assert.strictEqual(need, 0);
});

test("no Fire Aspect sword: kills nothing, whatever else it carries, and says so", async () => {
  const w = world({ inv: [blade(5, 0), { name: "iron_axe", count: 1, stackSize: 1 }] }); herd(w, 6);
  const r = w.run(cow({ breed: false }));
  r.start();
  assert.ok(await until(() => r.state.status === "waiting"), w.notes.join("\n"));
  r.stop();
  assert.strictEqual(w.hits.length, 0);
  assert.match(r.state.notes.join(), /Fire Aspect/);
});

test("sword: fetches the highest Looting with Fire Aspect from storage, never one a kit order waits for", () => {
  const w = world(), chest = { id: 7, x: 100, y: 64, z: 3 };
  const comp = list => ({ components: [{ type: "enchantments", data: { enchantments: list.map(([id, level]) => ({ id: registry.enchantmentsByName[id].id, level })) } }] });
  w.bot.registry = { ...registry, enchantments: registry.enchantments };
  const rows = { diamond_sword: [["fire_aspect", 2], ["looting", 3]], iron_sword: [["fire_aspect", 1], ["looting", 5]], netherite_sword: [["looting", 9]], golden_sword: [["fire_aspect", 1], ["looting", 8]] };
  w.shared.storage.sources = n => rows[n] ? [{ chest, count: 1, desc: comp(rows[n]) }] : [];
  w.shared.jobs = { kits: { claims: d => d.name === "golden_sword" } };
  const r = w.run(cow()); r.state.counts = { cow: { adults: 6, babies: 0, unknown: 0 } };
  assert.deepStrictEqual(r._.shopping(r.pen).map(x => [x.item, x.need]), [["iron_sword", 1]]);
  w.put(blade(4));   // it has a sword: only a trip home anyway swaps it for a better one
  assert.deepStrictEqual(r._.shopping(r.pen), []);
  assert.strictEqual(r._.shopping(r.pen, true)[0].item, "iron_sword");
  w.put(blade(6));
  assert.deepStrictEqual(r._.shopping(r.pen, true), []);
});

test("every hit comes just after a swing, so the sword can't sweep", async () => {
  const w = world({ inv: [blade(1)] }); herd(w, 3);
  const r = w.run(cow({ breed: false }), { napScale: 0.1 });
  r.start();
  assert.ok(await until(() => r.state.killed === 1), w.notes.join("\n"));
  r.stop();
  // 90% charge (a sweep) is about 550 ms after a swing. The hit comes 200 ms after it at full scale,
  // and never later than 50 ms here (the floor of the late-hit check at a tenth of the speed).
  assert.ok(w.hits.length && w.hits.every(h => h.swung < 55), JSON.stringify(w.hits));
});

test("a hit that couldn't go out soon after its swing waits for a new swing", async () => {
  // The bot is held up for a second between the swing and the hit (a busy moment): no hit then.
  const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [blade(1)] }); herd(w, 3);
  let lag = 0, held = false;
  const look = w.bot.lookAt; w.bot.lookAt = async p => { if (!held) { held = true; lag += 1000; } return look(p); };
  const r = w.run(cow({ breed: false }), { napScale: 0.1, now: () => Date.now() + lag });
  r.start();
  assert.ok(await until(() => r.state.killed === 1), w.notes.join("\n"));
  r.stop();
  assert.ok(held && w.hits[0].swings >= 2, JSON.stringify(w.hits));   // swung again before the first hit
});

test("sweeps: never hits where a sweep could take the last breeding pair; waits for them to spread out", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [blade(1)] });
  const a = w.mob("cow", 3.5, 4.5), b = w.mob("cow", 4.3, 4.5), c = w.mob("cow", 3.5, 5.3);   // all within a block of each other
  const r = w.run(cow({ breed: false }));
  r.start();
  assert.ok(await until(() => /spread out/.test(r.state.detail)), w.notes.join("\n"));
  assert.strictEqual(w.hits.length, 0);
  assert.match(r.state.detail, /last breeding pair/);
  c.position = new Vec3(7.5, 64, 7.5);   // one walks off: a sweep from hitting it reaches nobody
  assert.ok(await until(() => r.state.killed === 1), w.notes.join("\n"));
  r.stop();
  assert.ok(w.hits.every(h => h.id === c.id), JSON.stringify(w.hits));
  assert.ok(w.bot.entities[a.id] && w.bot.entities[b.id]);
});

test("sweeps: a player or a named animal next to a cow keeps the bot off that cow", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [blade(1)] }), [x, y, z] = herd(w, 3);
  w.bot.entities[90] = { id: 90, name: "player", type: "player", username: "Visitor", width: 0.6, height: 1.8, position: x.position.offset(-0.8, 0, 0), isValid: true };
  w.mob("cow", y.position.x - 0.8, y.position.z, { custom_name: "Daisy" });
  const r = w.run({ ...cow({ breed: false }), protectNames: ["Daisy"] });
  const s = r._.look(r.pen);
  assert.match(r._.sweepRisk(s, x), /player/);
  assert.match(r._.sweepRisk(s, y), /named/);
  assert.strictEqual(r._.sweepRisk(s, z), "");
  r.start();
  assert.ok(await until(() => r.state.killed === 1), w.notes.join("\n"));
  r.stop();
  assert.ok(w.hits.every(h => h.id === z.id), JSON.stringify(w.hits));
});

test("pen counts: logged when they change, and animals that go missing without the bot killing them are reported", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [blade(1)] }), cows = herd(w, 4);
  const r = w.run(cow({ breed: false }));
  r.start();
  assert.ok(await until(() => r.state.killed === 2 && r.state.status === "waiting"), w.notes.join("\n"));
  assert.ok(w.notes.some(n => /pen count: 4 grown cows$/.test(n)) && w.notes.some(n => /pen count: 2 grown cows$/.test(n)), w.notes.join("\n"));
  assert.ok(!w.notes.some(n => /missing/.test(n)), w.notes.join("\n"));   // its own kills aren't losses
  const left = cows.filter(e => w.bot.entities[e.id]);
  delete w.bot.entities[left[0].id];   // something else took one
  assert.ok(await until(() => r.state.lost === 1), w.notes.join("\n"));
  r.stop();
  assert.match(r.state.lastLoss, /^1 cow went missing from the pen without the bot killing it \(was 2 grown cows; killed 0; now 1 grown cow\)/);
  assert.ok(w.notes.some(n => /^alert: Animal farming: 1 cow went missing/.test(n)) && w.notes.some(n => /^warn: Animal farming: 1 cow went missing/.test(n)), w.notes.join("\n"));
});

test("one grown cow left can't breed: that is an alert", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [blade(1), { name: "wheat", count: 9 }] }); herd(w, 1);
  const r = w.run(cow());
  r.start();
  assert.ok(await until(() => r.state.status === "waiting"), w.notes.join("\n"));
  r.stop();
  assert.ok(w.notes.some(n => /^alert: Animal farming: needs two grown cows to breed/.test(n)), w.notes.join("\n"));
  assert.strictEqual(w.hits.length, 0);
});

test("food: low Food chests that storage can't fill are a request", () => {
  const D = require("better-sqlite3"), db = new D(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE chests(id,role,enabled,last_scanned_at); CREATE TABLE chest_contents(chest_id,item_name,count); CREATE TABLE shulker_contents(chest_id,item_name,count);");
  db.exec("INSERT INTO chests VALUES(1,'food',1,'x'),(2,'storage',1,'x'); INSERT INTO chest_contents VALUES(1,'bread',100),(2,'cooked_beef',50),(2,'dirt',999);");
  const s = store.create(db), foods = ["bread", "cooked_beef"];
  assert.strictEqual(s.foodShort(foods), 576 - 100 - 50);
  db.exec("INSERT INTO shulker_contents VALUES(2,'bread',1000)");
  assert.strictEqual(s.foodShort(foods), 0);
  db.exec("DELETE FROM shulker_contents; UPDATE chest_contents SET count=200 WHERE chest_id=1");
  assert.strictEqual(s.foodShort(foods), 0);   // above the refill minimum
  db.exec("DROP TABLE chests"); assert.strictEqual(s.foodShort(foods), 0);
});

// Feeding the young. A quiet pen: nothing to kill (no sword), nothing to breed unless a test says so.
const young = (o = {}, pen = {}) => ({ ...cow({ breed: false, feedYoung: true, ...o }), ...pen });
const waiting = async (w, r) => { r.start(); assert.ok(await until(() => r.state.status === "waiting"), w.notes.join("\n")); r.stop(); };
const wheat = count => Array.from({ length: Math.ceil(count / 64) }, (_, i) => ({ name: "wheat", count: Math.min(64, count - i * 64) }));

test("feeding the young: off by default; on, each gets its feedings and no named or grown one does", async () => {
  const setup = () => { const w = world({ inv: wheat(100) }); w.stock.wheat = 2000; herd(w, 2); return { w, calves: [w.mob("cow", 6.5, 6.5, { baby: true }), w.mob("cow", 3.5, 6.5, { baby: true })], pet: w.mob("cow", 7.5, 7.5, { baby: true, custom_name: "Rex" }) }; };
  let { w } = setup(); await waiting(w, w.run(young({ feedYoung: false }))); assert.strictEqual(w.meals.length, 0);
  let calves; ({ w, calves } = setup()); const r = w.run(young({}, { youngFeeds: 6 })); await waiting(w, r);
  assert.deepStrictEqual(calves.map(c => w.meals.filter(m => m.id === c.id).length), [6, 6]);
  assert.strictEqual(w.meals.length, 12); assert.strictEqual(w.bites.length, 0); assert.strictEqual(r.state.fedYoung, 12);
});
test("feeding the young: every animal it can breed, with its own feed", async () => {
  for (const [n, a] of Object.entries(A.ANIMALS).filter(([, x]) => x.feed.length)) for (const feed of a.feed) {
    const w = world({ inv: [{ name: feed, count: 40 }] }); w.stock[feed] = 2000; w.mob(n, 3.5, 3.5, { baby: true });
    await waiting(w, w.run({ animals: { [n]: { on: true, feedYoung: true } }, youngFeeds: 3 }));
    assert.deepStrictEqual(w.meals.map(m => m.held), [feed, feed, feed], `${n}, ${feed}`);
  }
});
test("feeding the young: breeding has its feed first, and one for each grown animal stays with the bot", async () => {
  const w = world({ inv: wheat(20) }); w.stock.wheat = 2000; herd(w, 12); w.mob("cow", 7.5, 7.5, { baby: true });
  const order = []; const bite = w.bites.push.bind(w.bites); w.bites.push = x => { order.push("breed"); return bite(x); }; w.onMeal = () => order.push("young");
  const r = w.run(young({ breed: true, keep: 12, max: 15 }, { youngFeeds: 40 })); await waiting(w, r);
  assert.strictEqual(w.bites.length, 4); assert.ok(order.lastIndexOf("breed") < order.indexOf("young"), order.join());
  assert.strictEqual(w.bot.inventory.items().find(i => i.name === "wheat").count, 12);
});
test("feeding the young: never under what stays in storage, nor when the stock can't be read, nor food while food is short", async () => {
  const go = async (feed, animal, change, extra) => { const w = world({ inv: [{ name: feed, count: 40 }] }); w.stock[feed] = 500; change?.(w); w.mob(animal, 3.5, 3.5, { baby: true }); const r = w.run({ animals: { [animal]: { on: true, feedYoung: true } } }, extra); await waiting(w, r); return [w.meals.length, r.state.notes.join()]; };
  assert.strictEqual((await go("wheat", "cow"))[0], 10);
  const low = await go("wheat", "cow", w => { w.stock.wheat = 499; }); assert.strictEqual(low[0], 0);
  assert.strictEqual((await go("wheat", "cow", w => { delete w.shared.storage; }))[0], 0);
  assert.strictEqual((await go("carrot", "pig", null, { foodNeed: () => 5 }))[0], 0); assert.strictEqual((await go("wheat", "cow", null, { foodNeed: () => 5 }))[0], 10);
});
test("feeding the young: only when grown ones are of use, and one that doesn't eat is left alone", async () => {
  let w = world({ inv: wheat(60) }); w.stock.wheat = 2000; w.stock.leather = 500; herd(w, 2); w.mob("cow", 6.5, 6.5, { baby: true });
  await waiting(w, w.run(young({ targets: { leather: 500 } }))); assert.strictEqual(w.meals.length, 0);
  w = world({ inv: wheat(60) }); w.stock.wheat = 2000; const c = w.mob("cow", 6.5, 6.5, { baby: true }), d = w.mob("cow", 3.5, 6.5, { baby: true }); c.sated = true;
  await waiting(w, w.run(young())); assert.deepStrictEqual([w.meals.filter(m => m.id === c.id).length, w.meals.filter(m => m.id === d.id).length], [0, 10]);
});
test("feeding the young: one that grows up meanwhile gets nothing more, and counts as fed for breeding", async () => {
  const w = world({ inv: wheat(60) }); w.stock.wheat = 2000; const c = w.mob("cow", 6.5, 6.5, { baby: true }), desk = { claims: new Map(), fed: new Map(), love: [] };
  w.onMeal = e => { if (w.meals.length === 3) e.metadata[META("cow").indexOf("baby")] = false; };
  await waiting(w, w.run(young(), { desk })); assert.strictEqual(w.meals.length, 3); assert.strictEqual(w.bites.length, 0);
  assert.ok(desk.fed.get(c.id) > Date.now()); assert.strictEqual(desk.love.length, 1);
});
test("feeding the young: fetches what storage can spare on top of the breeding feed", () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5) }); herd(w, 2); for (let i = 0; i < 6; i++) w.mob("cow", 2.5 + i, 7.5, { baby: true });
  const r = w.run(young({ breed: true, max: 10 })), take = () => r._.shopping(r.pen).map(x => [x.item, x.need]); r.state.counts = { cow: { adults: 2, babies: 6, unknown: 0 } };
  const ready = () => { const t = Date.now(); while (Date.now() - t < 40); r._.look(r.pen); }; r._.look(r.pen); ready();
  w.stock.wheat = 2000; assert.deepStrictEqual(take(), [["wheat", 64 + 64]]);
  w.stock.wheat = 540; assert.deepStrictEqual(take(), [["wheat", 64]]);   // only breeding
  w.put({ name: "wheat", count: 64 }); w.stock.wheat = 2000; assert.deepStrictEqual(take(), []);   // enough on it to begin with
  assert.strictEqual(store.validate({}).youngFloor, 500); assert.throws(() => store.validate({ youngFeeds: 0 }), /Feedings/);
});

test("shears sheep with wool, leaves lambs", async () => {
  const w = world({ inv: [{ name: "shears", count: 1, stackSize: 1 }] });
  w.mob("sheep", 3.5, 3.5); w.mob("sheep", 5.5, 3.5, { wool: 0x13 }); w.mob("sheep", 6.5, 6.5, { baby: true });
  const r = w.run({ animals: { sheep: { on: true, kill: false, breed: false } } });
  r.start();
  assert.ok(await until(() => r.state.status === "waiting"), w.notes.join("\n"));
  r.stop();
  assert.strictEqual(r.state.sheared, 1);
  assert.strictEqual(w.bot.inventory.items().find(i => i.name === "white_wool")?.count, 2);
  assert.strictEqual(w.hits.length, 0);
});

test("no nights in the End, where a bot's clock is tied to nothing", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [{ name: "beef", count: 5 }] }); herd(w, 6); w.bot.game = { ...w.bot.game, dimension: "the_end" }; w.bot.time = { timeOfDay: 0, serverSynced: false };
  const r = w.run(cow()); r.start(); await until(() => r.state.status === "night", 1500); assert.notStrictEqual(r.state.status, "night"); r.stop();
});

test("night: delivers, leaves with /home and stays out; a clock it can't trust counts as night", async () => {
  for (const time of [{ timeOfDay: 12000 }, { timeOfDay: 1000, serverSynced: false }]) {
    const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [{ name: "beef", count: 5 }] });
    herd(w, 6); w.bot.time = time;
    const r = w.run(cow());
    r.start();
    assert.ok(await until(() => r.state.status === "night"), w.notes.join("\n"));
    r.stop();
    assert.strictEqual(w.hits.length, 0);
    assert.strictEqual(w.trips.length, 1);
    assert.ok(w.bot.entity.position.distanceTo(HOME) < 1);
  }
});

test("Combat running away: no work in the pen", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5) }); herd(w, 6); w.shared.combat.isFleeing = () => true;
  const r = w.run(cow());
  r.start(); await new Promise(res => setTimeout(res, 300)); r.stop();
  assert.strictEqual(w.hits.length, 0);
  assert.match(w.notes.join("\n") + r.state.status, /stopped/);
});

test("two bots on one pen never go below the breeding stock", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5) }), cows = herd(w, 3), desk = { claims: new Map(), fed: new Map() };
  desk.claims.set(cows[0].id, { bot: 2, until: Date.now() + 60000 });   // the other bot is on this one
  const r = w.run(cow({ breed: false }), { desk });
  r.start();
  assert.ok(await until(() => r.state.status === "waiting" || r.state.killed), w.notes.join("\n"));
  await new Promise(res => setTimeout(res, 200)); r.stop();
  assert.strictEqual(w.hits.length, 0);
});

test("deliver now, and feed is kept", async () => {
  const w = world({ at: new Vec3(4.5, 64, 4.5), inv: [{ name: "beef", count: 5 }, { name: "wheat", count: 9 }] }); herd(w, 2);
  const r = w.run(cow({ breed: false, kill: false }));
  r.start();
  const res = await r.requestTrip(); r.stop();
  assert.ok(res.ok);
  assert.strictEqual(w.stock.beef, 5);
  assert.strictEqual(w.bot.inventory.items().find(i => i.name === "wheat")?.count, 9);
});

test("plugin: loads, registers its job, sets a pen up over the API, starts and stops a bot", async () => {
  const w = world({ at: new Vec3(1.5, 64, 1.5) }), rows = new Map(), routes = new Map(), connect = [];
  const route = m => (p, fn) => routes.set(`${m} ${p}`, fn);
  globalThis.TorikBotShared = w.shared;
  const list = [{ id: 1, name: "Farmer", state: { status: "online" } }, { id: 2, name: "Store", storageBot: true, state: { status: "online" } }];
  const plugin = require("../index");
  plugin.init({ db: { prepare: () => ({ get: k => rows.has(k) ? { value: rows.get(k) } : undefined, run: (k, v) => rows.set(k, v) }) }, log() {}, bot: { goals },
    bots: { list: () => list, storageBotId: () => 2, onConnect: f => connect.push(f), notify() {}, rolesChanged() {}, addRole() {} }, http: { get: route("get"), post: route("post"), put: route("put"), delete: route("delete") } });
  connect[0](w.bot, { id: 1 });
  const call = (key, params = {}, body = {}) => { let out, code = 200; routes.get(key)({ params, body }, { json: x => { out = x; }, status(c) { code = c; return this; } }); return { code, ...out }; };
  const job = w.shared.jobs.ranch;
  assert.match(call("post /ranch/:id/start", { id: "1" }, { pen: 1 }).error, /corners/);
  call("post /ranch/pens/:pid/corner/:n", { pid: "1", n: "1" }, { bot: 1 });
  const saved = call("put /ranch/pens/:pid", { pid: "1" }, { corner2: "8 64 8", gate: "4 64 0", animals: { cow: { on: true } } });
  assert.deepStrictEqual(saved.pens[0].corner1, { x: 1, y: 64, z: 1 });
  herd(w, 3);
  assert.deepStrictEqual(call("post /ranch/pens/:pid/count", { pid: "1" }, { bot: 1 }).result, { cow: { adults: 3, babies: 0, unknown: 0 } });
  assert.strictEqual(call("post /ranch/:id/start", { id: "2" }, { pen: 1 }).code, 409);
  assert.strictEqual(call("post /ranch/:id/start", { id: "1" }, { pen: 1 }).code, 200);
  assert.ok(job.has(1) && job.keep({ name: "wheat" }, 1) && !job.keep({ name: "beef" }, 1));
  assert.strictEqual(call("post /ranch/food", {}, { count: 20 }).food.asked, 20);
  assert.strictEqual(w.shared.ranch.requestFood(5, { from: "test" }).count, 25);
  assert.strictEqual(call("delete /ranch/food").food.asked, 0);
  await job.pause(1); assert.strictEqual(call("get /ranch").bots[0].work, null);
  job.resume(1); assert.ok(call("get /ranch").bots[0].work);
  call("post /ranch/:id/stop", { id: "1" });
  assert.ok(!job.has(1));
  assert.strictEqual(w.shared.ranch.requestFood(5).ok, false);
  plugin.shutdown(); delete globalThis.TorikBotShared;
});
