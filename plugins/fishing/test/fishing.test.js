const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const { findFishingSpot, catchOne, walkTo } = require("../src/fisher");
const { createRunner } = require("../src/runner");
const store = require("../src/store");
const wait = ms => new Promise(r => setTimeout(r, ms));

// A small world: grass floor at y=63 everywhere, a 5x5 pond (y=63, surface) at x 14..18.
function fakeBot({ rod = true, pond = true, wall = false } = {}) {
  const bot = new EventEmitter();
  bot.username = "Fisher";
  bot.entity = { position: new Vec3(0.5, 64, 0.5), height: 1.8 };
  bot.registry = { blocksByName: { water: { id: 9 } } };
  bot.pond = pond;
  const isPond = p => bot.pond && p.y === 63 && p.x >= 14 && p.x <= 18 && p.z >= -2 && p.z <= 2;
  bot.blockAt = p => {
    p = p.floored ? p.floored() : p;
    if (isPond(p)) return { name: "water", boundingBox: "empty" };
    if (wall && p.x === 13 && p.y >= 64 && p.y <= 70) return { name: "stone", boundingBox: "block" };
    if (p.y <= 63) return { name: "grass_block", boundingBox: "block" };
    return { name: "air", boundingBox: "empty" };
  };
  bot.findBlocks = ({ maxDistance }) => {
    const out = [];
    if (!bot.pond) return out;
    for (let x = 14; x <= 18; x++) for (let z = -2; z <= 2; z++) { const p = new Vec3(x, 63, z); if (p.distanceTo(bot.entity.position) <= maxDistance) out.push(p); }
    return out;
  };
  const items = rod ? [{ name: "fishing_rod" }] : [];
  bot.inventory = { items: () => items, emptySlotCount: () => 10 };
  bot.heldItem = null;
  bot.equip = async item => { bot.heldItem = item; };
  bot.lookAt = async p => { bot.lookedAt = p; };
  bot.chats = []; bot.chat = m => bot.chats.push(m);
  bot.activations = 0; bot.landOnGrass = false; let nextId = 100;
  // Right-click: casting spawns a bobber where the bot is looking; with a line out it reels in.
  bot.activateItem = () => {
    bot.activations++;
    const out = Object.values(bot.entities).find(e => e.name === "fishing_bobber");
    if (out) { delete bot.entities[out.id]; return; }
    if (bot.noBobber || !bot.lookedAt) return;
    const p = bot.landOnGrass ? new Vec3(10.5, 64.05, 0.5) : new Vec3(bot.lookedAt.x, 63.9, bot.lookedAt.z);
    const id = nextId++; bot.entities[id] = { id, name: "fishing_bobber", position: p };
  };
  bot.entities = {};
  bot.fish = async () => { bot.activations++; await wait(5); };
  bot.walks = []; bot.controls = {};
  bot.setControlState = (k, v) => {
    bot.controls[k] = v;
    if (k === "forward" && v && bot.lookedAt) {   // crude physics: step 0.25 toward where it looks
      const p = bot.entity.position, t = bot.lookedAt, d = Math.hypot(t.x - p.x, t.z - p.z);
      if (d > 0.01) { const k2 = Math.min(1, 0.25 / d); bot.entity.position = new Vec3(p.x + (t.x - p.x) * k2, p.y, p.z + (t.z - p.z) * k2); }
    }
  };
  bot.clearControlStates = () => { bot.controls = {}; };
  bot.pathfinder = { movements: { own: true }, setMovements(m) { this.movements = m; }, setGoal() {},
    // Like the real pathfinder 2.4.5: with no path it reports "noPath" with an empty path and then RESOLVES.
    goto: async g => { bot.walks.push(new Vec3(g.x, g.y, g.z)); if (bot.blockPaths) { bot.emit("path_update", { status: "noPath", path: [] }); return; } bot.emit("path_update", { status: "success", path: [1, 2] }); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); } };
  return bot;
}
const goals = { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
const fast = { settleMs: 30, pause: () => 0 };
const cfg = over => () => ({ ...store.DEFAULTS, warpWaitSeconds: 0, ...over });

test("finds a dry spot next to open water with a clear view", () => {
  const bot = fakeBot();
  const spot = findFishingSpot(bot, 32);
  assert.ok(!spot.reason, spot.reason);
  assert.equal(spot.stand.y, 64);
  assert.equal(bot.blockAt(spot.stand.offset(0, -1, 0)).name, "grass_block", "stands on dry land");
  const shore = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => bot.blockAt(spot.stand.offset(dx, -1, dz)).name === "water");
  assert.ok(shore, `stand ${spot.stand} is right at the water's edge`);
  assert.equal(bot.blockAt(spot.water).name, "water");
  assert.match(findFishingSpot(fakeBot({ pond: false }), 32).reason, /no water within 32 blocks/);
  assert.match(findFishingSpot(bot, 5).reason, /no water within 5/);
});

test("a wall between land and water rules that side out", () => {
  const bot = fakeBot({ wall: true });
  const spot = findFishingSpot(bot, 32);
  assert.ok(!spot.reason, spot.reason);
  assert.ok(spot.stand.x >= 14 || spot.stand.z > 2 || spot.stand.z < -2, `stand ${spot.stand} must not be behind the wall`);
});

test("catchOne reels in after the time limit", async () => {
  const bot = fakeBot(); bot.fish = () => new Promise(() => {});
  assert.equal(await catchOne(bot, 30), false);
  assert.equal(bot.activations, 1);
});

test("auto mode keeps catching with the rod in hand", async () => {
  const bot = fakeBot(); const notes = [];
  const r = createRunner({ ...fast, goals, bot, mode: "auto", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start(); await wait(1700); r.stop();
  assert.equal(bot.heldItem.name, "fishing_rod");
  assert.ok(r.state.catches >= 2, `caught ${r.state.catches}`);
  assert.ok(notes.some(n => /found open water/.test(n)));
  assert.equal(bot.walks.length, 1, "walks once, then fishes from there");
});

test("auto mode pauses without a rod", async () => {
  const bot = fakeBot({ rod: false }); const notes = [];
  const r = createRunner({ ...fast, goals, bot, mode: "auto", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start(); await wait(50); r.stop();
  assert.ok(notes.some(n => n.startsWith("alert:") && /no fishing rod/.test(n)));
});

test("AFK mode warps, casts once, and recasts only when needed", async () => {
  const bot = fakeBot(); const notes = [];
  let ok = false;
  const r = createRunner({ ...fast, goals, bot, mode: "afk", config: cfg(), online: () => ok, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start();
  r.afkCheck(); await wait(20);
  assert.deepEqual(bot.chats, [], "waits until the bot is in game");
  ok = true; r.afkCheck(); await wait(80);
  assert.deepEqual(bot.chats, ["/warp afk"]);
  assert.equal(bot.walks.length, 1, "walked to the water");
  assert.equal(bot.activations, 1);
  r.afkCheck(); await wait(20);
  assert.equal(bot.activations, 1, "no second right-click while all is well");
  bot.heldItem = { name: "stone" }; bot.entities = {}; r.afkCheck(); await wait(80);
  assert.equal(bot.activations, 2); assert.equal(bot.chats.length, 1, "rod put back without warping");
  bot.entity.position = new Vec3(-12.5, 64, 0.5); bot.entities = {};
  r.afkCheck(); await wait(80);
  assert.equal(bot.chats.length, 2, "warps again after being moved away");
  assert.equal(bot.activations, 3);
  r.stop();
  assert.equal(bot.activations, 3, "stopping AFK mode doesn't click");
});

test("AFK mode without water retries later instead of spamming the warp", async () => {
  const bot = fakeBot({ pond: false }); const notes = [];
  const r = createRunner({ ...fast, goals, bot, mode: "afk", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start(); await wait(50); r.afkCheck(); await wait(50); r.afkCheck(); await wait(50); r.stop();
  assert.equal(bot.chats.length, 1);
  assert.ok(notes.some(n => /no water within 32 blocks/.test(n)));
});

test("when a path fails it tries other spots and says why", async () => {
  const bot = fakeBot(); bot.blockPaths = true; const notes = [];
  const r = createRunner({ ...fast, goals, bot, mode: "afk", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start(); await wait(80); r.stop();
  assert.equal(bot.walks.length, 3);
  assert.equal(new Set(bot.walks.map(String)).size, 3, "three different spots");
  assert.ok(notes.some(n => /couldn't walk to .* \(the pathfinder found no path there\)/.test(n)));
  assert.ok(notes.some(n => /couldn't reach any spot/.test(n)));
  assert.equal(bot.activations, 0);
});

test("death clears the spot so the next check warps again", async () => {
  const bot = fakeBot();
  const r = createRunner({ ...fast, goals, bot, mode: "afk", config: cfg(), online: () => true, notify: () => {}, log: () => {} });
  r.start(); await wait(50);
  bot.emit("death"); bot.entities = {}; r.afkCheck(); await wait(80); r.stop();
  assert.equal(bot.chats.length, 2);
});

test("random shore spots: different picks, all next to the water", () => {
  const picks = new Set();
  for (let i = 0; i < 30; i++) {
    const bot = fakeBot();
    const spot = findFishingSpot(bot, 32);
    picks.add(spot.stand.toString());
    assert.ok(spot.choices > 1);
  }
  assert.ok(picks.size > 3, `only ${picks.size} distinct spots`);
});

test("AFK cast that lands on grass is reeled in and retried, then reported", async () => {
  const bot = fakeBot(); bot.landOnGrass = true; const notes = [];
  const r = createRunner({ ...fast, goals, bot, mode: "afk", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start();
  await wait(1500);
  const status = r.state.status; r.stop();
  assert.ok(notes.some(n => /cast 1 of 3 failed: the bobber landed on grass_block/.test(n)), notes.join("\n"));
  assert.ok(notes.some(n => /couldn't get the line into the water/.test(n)));
  assert.ok(!notes.some(n => /line is in the water/.test(n)), "never claims success");
  assert.equal(status, "paused");
});

test("AFK success is only reported once the bobber is in the water", async () => {
  const bot = fakeBot(); const notes = [];
  const r = createRunner({ ...fast, goals, bot, mode: "afk", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start(); await wait(500); r.stop();
  assert.ok(notes.some(n => /line is in the water at/.test(n)), notes.join("\n"));
  const p = bot.entity.position.floored();
  assert.ok([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => bot.blockAt(p.offset(dx, -1, dz)).name === "water"), `bot stands at the water's edge (at ${p})`);
  assert.deepEqual(bot.pathfinder.movements, { own: true }, "the bot's own walking rules are put back");
});

test("finishes the last stretch itself when the pathfinder stops short", async () => {
  const bot = fakeBot();
  bot.pathfinder.goto = async g => { bot.entity.position = new Vec3(g.x + 0.5 - 1.6, g.y, g.z + 0.5); };   // 1.6 blocks short
  const r = await walkTo(bot, goals, new Vec3(12, 64, 0), 5000, { stuckMs: 300 });
  assert.equal(r.status, "arrived");
  assert.ok(Math.hypot(bot.entity.position.x - 12.5, bot.entity.position.z - 0.5) <= 0.8);
});

test("notices when it's stuck, hops back, and retries", async () => {
  const bot = fakeBot(); let calls = 0; const stuck = [];
  bot.pathfinder.goto = g => { calls++; if (calls === 1) return new Promise(() => {}); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); return Promise.resolve(); };
  const r = await walkTo(bot, goals, new Vec3(12, 64, 0), 10000, { stuckMs: 300, onStuck: n => stuck.push(n) });
  assert.equal(r.status, "arrived"); assert.deepEqual(stuck, [1]); assert.equal(calls, 2);
});

test("gives up with a clear reason when it stays stuck", async () => {
  const bot = fakeBot();
  bot.pathfinder.goto = () => new Promise(() => {});
  bot.entity.position = new Vec3(0.5, 64, 0.5);
  await assert.rejects(walkTo(bot, goals, new Vec3(12, 64, 0), 20000, { stuckMs: 200, retries: 2 }), /got stuck 3 times/);
  assert.deepEqual(bot.controls, {}, "no keys left pressed");
});

const junk = require("../src/junk");
// Puts items in slots the way the game does; one that was thrown leaves its slot empty.
function hold(bot, inv) {
  inv.forEach((i, k) => { i.slot = 9 + k; });
  bot.inventory.items = () => inv.filter(i => i.count > 0);
  Object.defineProperty(bot.inventory, "slots", { configurable: true, get: () => { const s = []; for (const i of bot.inventory.items()) s[i.slot] = i; return s; } });
}
test("junk list: IDs are normalised and the rod is refused", () => {
  assert.equal(junk.normalize(" minecraft:Rotten_Flesh "), "rotten_flesh");
  assert.throws(() => junk.normalize("minecraft:fishing_rod"), /rod/);
  assert.throws(() => junk.normalize("not an id!"), /isn't a Minecraft item ID/);
});

test("tosses junk toward the water but never the rod", async () => {
  const bot = fakeBot(); const tossed = [];
  const inv = [{ name: "fishing_rod", count: 1 }, { name: "rotten_flesh", count: 3 }, { name: "cod", count: 5 }, { name: "leather_boots", count: 1 }];
  hold(bot, inv);
  bot.heldItem = inv[0];
  bot.tossStack = async item => { tossed.push(item.name); item.count = 0; };
  const n = await junk.tossJunk(bot, ["rotten_flesh", "leather_boots", "fishing_rod"], new Vec3(15, 63, 0));
  assert.equal(n, 4); assert.deepEqual(tossed, ["rotten_flesh", "leather_boots"]);
  assert.equal(Math.floor(bot.lookedAt.x), 15, "looked at the water first");
});

const real = () => { const r = require("prismarine-registry")("26.1"), Item = require("prismarine-item")(r); return (name, count = 1, components = []) => { const i = new Item(r.itemsByName[name].id, count); if (components.length) { i.components = components; i.componentMap = new Map(components.map(c => [c.type, c])); } return i; }; };
const name = text => ({ type: "custom_name", data: { type: "string", value: text } });
test("an item with a name or data of its own is never junk, whatever kind it is", async () => {
  const make = real(), bot = fakeBot(), tossed = [];
  const keep = [make("stick", 1, [name("A key")]), make("string", 1, [{ type: "custom_data", data: { type: "compound", value: { key: { type: "string", value: "x" } } } }]),
    make("leather", 1, [{ type: "lore", data: [{ type: "string", value: "From an event" }] }]), make("potion", 1, [{ type: "potion_contents", data: { potionId: 0, customEffects: [], customName: "event" } }]), make("potion", 1, [{ type: "potion_contents", data: { potionId: 12, customEffects: [] } }])];
  const go = [make("stick", 5), make("leather_boots", 1, [{ type: "damage", data: 12 }]), make("potion", 1, [{ type: "potion_contents", data: { potionId: 0, customEffects: [] } }])];
  hold(bot, [...keep, ...go]);
  bot.tossStack = async i => { tossed.push(i); i.count = 0; };
  assert.equal(await junk.tossJunk(bot, junk.COMMON, new Vec3(15, 63, 0)), 7);
  assert.deepEqual(tossed, go); assert.deepEqual(bot.inventory.items(), keep);
  assert.equal(junk.junkIn(bot, junk.COMMON).length, 0, "and it isn't looked at as junk again");
});
test("servers before 1.20.5: wear and water bottles are fine to throw, names and other data aren't", () => {
  const old = (n, value) => ({ name: n, count: 1, nbt: { type: "compound", value } });
  assert.ok(junk.ordinary(old("leather_boots", { Damage: { type: "int", value: 12 } })));
  assert.ok(junk.ordinary(old("potion", { Potion: { type: "string", value: "minecraft:water" } })));
  assert.ok(!junk.ordinary(old("potion", { Potion: { type: "string", value: "minecraft:luck" } })));
  assert.ok(!junk.ordinary(old("stick", { display: { type: "compound", value: {} } })));
  assert.ok(!junk.ordinary(old("stick", { constructor: { type: "int", value: 1 } })));
});
test("the slot is looked at again right before the throw", async () => {
  const make = real(), bot = fakeBot(), tossed = [], inv = [make("stick", 5), make("string", 3), make("bone", 2)];
  hold(bot, inv);
  // While the first stack goes, a key lands in the second one's slot and the third one is gone.
  const key = make("string", 1, [name("A key")]);
  bot.tossStack = async i => { tossed.push(i.name); i.count = 0; key.slot = inv[1].slot; inv[1] = key; inv[2].count = 0; };
  assert.equal(await junk.tossJunk(bot, junk.COMMON, new Vec3(15, 63, 0)), 5);
  assert.deepEqual(tossed, ["stick"]);
});

test("auto mode throws junk away between casts; AFK mode on its checks", async () => {
  for (const mode of ["auto", "afk"]) {
    const bot = fakeBot(); const tossed = [];
    const inv = [{ name: "fishing_rod", count: 1 }, { name: "rotten_flesh", count: 2 }];
    hold(bot, inv);
    bot.tossStack = async item => { tossed.push(item.name); item.count = 0; };
    const r = createRunner({ ...fast, goals, bot, mode, config: cfg({ junkItems: ["rotten_flesh"] }), online: () => true, notify: () => {}, log: () => {} });
    r.start(); await wait(900); if (mode === "afk") { r.afkCheck(); await wait(400); } r.stop();
    assert.deepEqual(tossed, ["rotten_flesh"], mode);
    assert.equal(r.state.junkTossed, 2, mode);
  }
});

test("junk list setting is saved normalised", () => {
  const { DatabaseSync } = require("node:sqlite");
  const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const s = store.create({ prepare: q => d.prepare(q) });
  assert.deepEqual(s.setConfig({ junkItems: ["minecraft:Bowl", "bowl", "", "string"] }).junkItems, ["bowl", "string"]);
  assert.throws(() => s.setConfig({ junkItems: ["fishing_rod"] }));
});

test("AFK mode: a full inventory sends the bot home to dump, then it warps back and casts", async () => {
  const bot = fakeBot(); const notes = []; const trips = [];
  let free = 10; bot.inventory.emptySlotCount = () => free;
  const homeDump = () => ({ autoWhenFull: () => true, run: async (id, b, why) => { trips.push([id, why]); free = 20; } });
  const r = createRunner({ ...fast, goals, bot, id: 7, homeDump, mode: "afk", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start(); await wait(80);
  assert.equal(bot.chats.length, 1); assert.equal(bot.activations, 1);
  free = 0; r.afkCheck(); await wait(150);
  assert.deepEqual(trips, [[7, "inventory is full"]]);
  assert.equal(bot.chats.length, 2, "warps back after the trip");
  assert.equal(r.state.homeTrips, 1);
  r.requestTrip(); await wait(150);
  assert.deepEqual(trips[1], [7, "you asked it to"]);
  r.stop();
});

test("auto mode: full inventory without the auto setting just waits", async () => {
  const bot = fakeBot(); const notes = []; const trips = [];
  bot.inventory.emptySlotCount = () => 0;
  const homeDump = () => ({ autoWhenFull: () => false, run: async () => trips.push(1) });
  const r = createRunner({ ...fast, goals, bot, id: 7, homeDump, mode: "auto", config: cfg(), online: () => true, notify: (t, k) => notes.push(k + ":" + t), log: () => {} });
  r.start(); await wait(50); r.stop();
  assert.equal(trips.length, 0); assert.ok(notes.some(n => /inventory is full, waiting/.test(n)));
});

test("requestTrip returns a promise that resolves after the trip (Dump all bots), and on stop", async () => {
  const bot = fakeBot(); const trips = [];
  bot.inventory.emptySlotCount = () => 20;
  const homeDump = () => ({ autoWhenFull: () => false, run: async (id, b, why) => { trips.push(why); return { stored: 12, left: 0, message: 'Put 12 items in "dumpchest"' }; } });
  const r = createRunner({ ...fast, goals, bot, id: 7, homeDump, mode: "afk", config: cfg(), online: () => true, notify: () => {}, log: () => {} });
  r.start(); await wait(80);
  const res = await r.requestTrip("dump all bots");
  assert.deepEqual(trips, ["dump all bots"]);
  assert.equal(res.ok, true); assert.match(res.message, /dumpchest/);
  const pending = r.requestTrip("again"); r.stop();
  assert.equal((await pending).ok !== undefined, true);
});
