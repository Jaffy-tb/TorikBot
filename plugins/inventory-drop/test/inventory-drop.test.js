const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { Vec3 } = require("vec3");
const { dropInventory } = require("../src/dropper");
const { parse, onWhisper } = require("../src/whisper");
const settings = require("../src/settings");

const goals = { GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z, kind: "block" }); } }, GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r, kind: "near" }); } } };

function fakeBot({ items, chests = [], players = {}, capacity = Infinity }) {
  const bot = new EventEmitter();
  bot.username = "Torik";
  bot.entity = { position: new Vec3(0, 64, 0) };
  bot.registry = { foodsByName: { bread: {} }, blocksByName: { chest: { id: 1 }, trapped_chest: { id: 2 }, barrel: { id: 3 } } };
  let inv = items.map(i => ({ ...i }));
  bot.inventory = { items: () => inv.filter(i => i.count > 0) };
  const stored = {};
  bot.stored = stored; bot.tossed = []; bot.walks = [];
  bot.findBlocks = ({ maxDistance }) => chests.filter(p => p.distanceTo(bot.entity.position) <= maxDistance);
  bot.blockAt = p => ({ position: p });
  // A chest window: 27 chest slots, then the bot's 36 slots. Shift-clicks move a whole
  // stack (as much as fits under capacity) into the chest.
  bot.clicks = [];
  bot.openContainer = async block => {
    const key = block.position.toString(); stored[key] = stored[key] || 0;
    const w = { inventoryStart: 27, inventoryEnd: 63, slots: [], selectedItem: null, close() {} };
    inv.filter(i => i.count > 0).forEach((it, k) => { w.slots[27 + k] = it; });
    bot.currentWindow = w; bot._key = key; return w;
  };
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow; bot.clicks.push(mode);
    const it = w.slots[slot]; const n = Math.min(it.count, capacity - stored[bot._key]);
    if (n <= 0) return; stored[bot._key] += n; it.count -= n; if (!it.count) w.slots[slot] = null;
  };
  bot.closeWindow = () => { bot.currentWindow = null; };
  bot.players = players;
  bot.lookAt = async () => {};
  bot.tossStack = async item => { bot.tossed.push(item.name); item.count = 0; };
  return bot;
}
const base = bot => ({ goals, walk: async goal => bot.walks.push(goal.kind) });
const ITEMS = [{ type: 10, name: "cobblestone", count: 64 }, { type: 11, name: "diamond", count: 3 }, { type: 12, name: "bread", count: 5 }];

test("puts everything but food into the nearest chest", async () => {
  const bot = fakeBot({ items: ITEMS, chests: [new Vec3(8, 64, 0), new Vec3(2, 64, 0), new Vec3(30, 64, 0)] });
  const r = await dropInventory(bot, { ...base(bot) });
  assert.equal(r.toChests, 67);
  assert.deepEqual(r.chests, ["2, 64, 0"]);
  assert.equal(r.left, 0);
  assert.deepEqual(bot.inventory.items().map(i => i.name), ["bread"]);
  assert.deepEqual(bot.walks, []);
});

test("walks to a chest out of reach and skips excluded chests", async () => {
  const bot = fakeBot({ items: ITEMS, chests: [new Vec3(2, 64, 0), new Vec3(7, 64, 0)] });
  const r = await dropInventory(bot, { ...base(bot), skipChest: p => p.x === 2 });
  assert.deepEqual(r.chests, ["7, 64, 0"]);
  assert.deepEqual(bot.walks, ["block"]);
});

test("no chest nearby: drops at a trusted player's feet, ignores untrusted", async () => {
  const players = {
    Griefer: { username: "Griefer", entity: { position: new Vec3(3, 64, 0) } },
    Alex: { username: "Alex", entity: { position: new Vec3(20, 64, 0), height: 1.8 } }
  };
  const bot = fakeBot({ items: ITEMS, chests: [new Vec3(40, 64, 0)], players });
  const r = await dropInventory(bot, { ...base(bot), isTrusted: n => n === "Alex" });
  assert.equal(r.player, "Alex");
  assert.deepEqual(bot.tossed, ["cobblestone", "diamond"]);
  assert.deepEqual(bot.walks, ["near"]);
});

test("full chest falls back to the player; chest-only mode leaves the rest", async () => {
  const players = { Alex: { username: "Alex", entity: { position: new Vec3(1, 64, 1) } } };
  let bot = fakeBot({ items: ITEMS, chests: [new Vec3(2, 64, 0)], players, capacity: 64 });
  let r = await dropInventory(bot, { ...base(bot), isTrusted: () => true });
  assert.equal(r.toChests, 64); assert.equal(r.tossed, 3);
  bot = fakeBot({ items: ITEMS, chests: [], players });
  r = await dropInventory(bot, { ...base(bot), mode: "chest", isTrusted: () => true });
  assert.equal(r.left, 67); assert.match(r.message, /no usable chest within 10 blocks/);
});

test("nothing to do when no target", async () => {
  const bot = fakeBot({ items: ITEMS });
  const r = await dropInventory(bot, { ...base(bot) });
  assert.equal(r.left, 67);
  assert.match(r.message, /no chest within 10 blocks and no trusted player in sight/);
});

test("whisper parsing and spoof protection", () => {
  assert.deepEqual(parse("Alex whispers to you: !drop"), { username: "Alex", message: "!drop" });
  assert.deepEqual(parse("[Alex -> me] !drop"), { username: "Alex", message: "!drop" });
  assert.equal(parse("<Griefer> Alex whispers to you: !drop"), null);
  const bot = new EventEmitter(); bot.username = "Torik";
  bot.players = { Alex: { username: "Alex", uuid: "aaaa-1111" }, Griefer: { username: "Griefer", uuid: "bbbb-2222" } };
  const got = []; onWhisper(bot, (u, m) => got.push(u + ":" + m));
  bot.emit("messagestr", "[Alex -> me] !drop", "system", null, null);
  bot.emit("messagestr", "Alex whispers to you: !drop", "chat", null, "aaaa1111");
  bot.emit("messagestr", "Alex whispers to you: !drop", "chat", null, "bbbb2222"); // signed by someone else
  assert.deepEqual(got, ["Alex:!drop", "Alex:!drop"]);
});

test("settings: trusted list and storage chests read from other plugins' tables", () => {
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const s = settings.create({ prepare: q => d.prepare(q), exec: q => d.exec(q) });
  assert.equal(s.isTrusted("Alex"), false); assert.equal(s.hasTrustedPlugin(), false);
  d.exec("CREATE TABLE trusted_players (name TEXT PRIMARY KEY COLLATE NOCASE)"); d.exec("INSERT INTO trusted_players VALUES ('Alex')");
  d.exec("CREATE TABLE chests (x INTEGER, y INTEGER, z INTEGER)"); d.exec("INSERT INTO chests VALUES (1,2,3)");
  assert.ok(s.isTrusted("alex")); assert.ok(s.isStorageChest({ x: 1, y: 2, z: 3 }));
  assert.throws(() => s.setConfig({ whisperCommand: "two words" }));
  assert.equal(s.setConfig({ radius: 99 }).radius, 32);
});

test("items on the keep list stay in the inventory, with * wildcards", async () => {
  const items = [...ITEMS, { type: 13, name: "diamond_pickaxe", count: 1 }, { type: 14, name: "totem_of_undying", count: 1 }];
  const bot = fakeBot({ items, chests: [new Vec3(2, 64, 0)] });
  const r = await dropInventory(bot, { ...base(bot), keep: ["*_pickaxe", "minecraft:Totem_of_undying"] });
  assert.equal(r.toChests, 67);
  assert.deepEqual(bot.inventory.items().map(i => i.name).sort(), ["bread", "diamond_pickaxe", "totem_of_undying"]);
});

test("keep list is saved cleaned up and rejects bad ids", () => {
  const db = new DatabaseSync(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const s = settings.create(db);
  assert.deepEqual(s.config().keepItems, []);
  s.setConfig({ keepItems: [" minecraft:Diamond_Sword ", "*_pickaxe", "diamond_sword", ""] });
  assert.deepEqual(s.config().keepItems, ["diamond_sword", "*_pickaxe"]);
  assert.throws(() => s.setConfig({ keepItems: ["diamond sword"] }), /isn't an item id/);
  s.setConfig({ radius: 5 });
  assert.deepEqual(s.config().keepItems, ["diamond_sword", "*_pickaxe"]);
});

test("deposits with shift-clicks only, and holds food (not a custom item) when opening the chest", async () => {
  const bot = fakeBot({ items: ITEMS, chests: [new Vec3(2, 64, 0)] });
  const slots = Array(46).fill(null); slots[36] = { name: "goat_horn", customName: "seek", components: [{ type: "instrument" }] }; slots[38] = { name: "bread", components: [] };
  bot.inventory.slots = slots; bot.quickBarSlot = 0; bot.setQuickBarSlot = q => { bot.quickBarSlot = q; };
  const open = bot.openContainer; bot.openContainer = async b => { assert.equal(bot.quickBarSlot, 2, "holding bread"); return open(b); };
  const r = await dropInventory(bot, { ...base(bot) });
  assert.equal(r.toChests, 67);
  assert.ok(bot.clicks.length && bot.clicks.every(m => m === 1), "only shift-clicks");
});

test("a full chest moves on to the next one", async () => {
  const bot = fakeBot({ items: ITEMS, chests: [new Vec3(2, 64, 0), new Vec3(3, 64, 0)], capacity: 40 });
  const r = await dropInventory(bot, { ...base(bot) });
  assert.equal(r.toChests, 67); assert.equal(r.chests.length, 2); assert.equal(r.left, 0);
});

test("home trip: /home, then the storage Drop-Off chest, keeping what the caller keeps", async () => {
  const { homeDump } = require("../src/trip");
  const items = [...ITEMS, { type: 13, name: "fishing_rod", count: 1 }];
  const bot = fakeBot({ items, chests: [] });
  bot.chats = []; bot.chat = m => { bot.chats.push(m); setTimeout(() => { bot.entity.position = new Vec3(500, 64, 500); }, 30); };
  bot.blockAt = p => ({ position: p, name: "chest" });
  const cfg = { tripMethod: "home", homeCommand: "/home", homeSpot: null, tripWaitSeconds: 0 };
  const says = [];
  const r = await homeDump(bot, { cfg, goals, keep: i => i.name === "fishing_rod" || i.name === "bread", walk: async g => bot.walks.push(g.kind),
    dropoffs: () => [{ x: 900, y: 64, z: 900 }, { x: 502, y: 64, z: 500 }], say: t => says.push(t) });
  assert.deepEqual(bot.chats, ["/home"]);
  assert.equal(r.stored, 67); assert.equal(r.left, 0);
  assert.deepEqual(bot.inventory.items().map(i => i.name).sort(), ["bread", "fishing_rod"]);
  assert.ok(bot.clicks.every(m => m === 1));
});

test("home trip refuses without a Drop-Off chest near home", async () => {
  const { homeDump } = require("../src/trip");
  const bot = fakeBot({ items: ITEMS });
  await assert.rejects(homeDump(bot, { cfg: { tripMethod: "walk", homeSpot: { x: 3, y: 64, z: 0 } }, goals, keep: () => false, walk: async () => {}, dropoffs: () => [] }), /no Drop-Off chest/);
});

// Named dump chest ("dumpchest"): only a chest whose window title matches gets items.
function namedBot(titles, items = ITEMS) {
  const bot = fakeBot({ items, chests: Object.keys(titles).map(k => new Vec3(...k.split(",").map(Number))) });
  bot.blockAt = p => ({ position: p, name: "chest" });
  const open = bot.openContainer;
  bot.openContainer = async block => { const w = await open(block); w.title = titles[`${block.position.x},${block.position.y},${block.position.z}`]; return w; };
  return bot;
}
const namedCfg = { tripMethod: "walk", homeSpot: { x: 0, y: 64, z: 0 }, onlyNamedChest: true, dumpChestName: "dumpchest", probeRadius: 16 };

test("named chest: dumps only into the chest called dumpchest (JSON title), never another chest", async () => {
  const { dumpNear } = require("../src/trip");
  const bot = namedBot({ "2,64,0": '{"text":"Food"}', "3,64,0": '{"text":"","extra":[{"text":"dumpchest"}]}' });
  const remembered = [];
  const r = await dumpNear(bot, { cfg: namedCfg, goals, keep: i => i.name === "bread", walk: async () => {},
    dropoffs: () => [{ x: 2, y: 64, z: 0 }], namedChests: () => [], remember: (n, p) => remembered.push(p.toString()) });
  assert.equal(r.stored, 67);
  assert.equal(bot.stored["(2, 64, 0)"] || 0, 0);
  assert.equal(bot.stored["(3, 64, 0)"], 67);
  assert.deepEqual(remembered, ["(3, 64, 0)"]);
  assert.match(r.message, /"dumpchest"/);
});

test("named chest: a known spot whose chest was renamed gets nothing, and no dumpchest means an error", async () => {
  const { dumpNear } = require("../src/trip");
  const bot = namedBot({ "2,64,0": "Storage 4" });
  await assert.rejects(dumpNear(bot, { cfg: namedCfg, goals, keep: () => false, walk: async () => {},
    namedChests: () => [{ x: 2, y: 64, z: 0 }] }), /named "Storage 4", not "dumpchest"|no chest named "dumpchest"/);
  assert.equal(bot.stored["(2, 64, 0)"] || 0, 0);
  assert.equal(bot.inventory.items().length, 3);
});

test("named chest: keep() gets the inventory slot, so a caller can keep one stack and dump another of the same item", async () => {
  const { dumpNear } = require("../src/trip");
  const items = [{ type: 10, name: "cobblestone", count: 64, slot: 9 }, { type: 10, name: "cobblestone", count: 64, slot: 10 }];
  const bot = namedBot({ "2,64,0": "dumpchest" }, items);
  const r = await dumpNear(bot, { cfg: namedCfg, goals, keep: (i, slot) => slot === 10, walk: async () => {}, namedChests: () => [{ x: 2, y: 64, z: 0 }] });
  assert.equal(r.stored, 64); assert.equal(bot.inventory.items().length, 1);
});

test("settings: dumpchest found by the storage plugin's scan, case and spaces ignored; remember() adds spots", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE chests(id INTEGER PRIMARY KEY, name TEXT, x INT, y INT, z INT, role TEXT, enabled INT, detected_name TEXT)");
  db.prepare("INSERT INTO chests(name,x,y,z,role,enabled,detected_name) VALUES (?,?,?,?,?,?,?)").run("a", 1, 64, 1, "dropoff", 1, "Dump Chest");
  db.prepare("INSERT INTO chests(name,x,y,z,role,enabled,detected_name) VALUES (?,?,?,?,?,?,?)").run("b", 5, 64, 5, "storage", 1, "Ores");
  const s = settings.create(db);
  assert.equal(s.config().onlyNamedChest, true); assert.equal(s.config().dumpChestName, "dumpchest");
  assert.deepEqual(s.namedChests("dumpchest"), [{ x: 1, y: 64, z: 1, pri: 0 }]);
  s.remember("dumpchest", { x: 9, y: 70, z: 9 });
  assert.equal(s.namedChests("dumpchest").length, 2);
  assert.equal(s.job(3, 3), "storage");
  db.prepare("INSERT INTO settings VALUES ('gathering_running', ?)").run(JSON.stringify({ 4: true }));
  assert.equal(s.job(4, 3), "gathering");
  assert.throws(() => s.setConfig({ dumpChestName: "" }));
});

test("Drop inventory button with the name rule: only the storage bot's dumpchest (a Drop-Off chest further away), never the nearest chest", async () => {
  const { dumpNear } = require("../src/trip");
  const bot = namedBot({ "2,64,0": "Random chest", "60,64,0": '{"text":"dumpchest"}' });
  const walked = [];
  const r = await dropInventory(bot, { mode: "chest", goals, walk: async () => {}, dumpChest: async () => {
    const d = await dumpNear(bot, { cfg: namedCfg, search: 128, goals, keep: i => i.name === "bread", walk: async g => walked.push(`${g.x},${g.z}`),
      dropoffs: () => [{ x: 60, y: 64, z: 0 }], namedChests: () => [] });
    return { stored: d.stored, where: '"dumpchest"' };
  } });
  assert.equal(bot.stored["(2, 64, 0)"] || 0, 0);
  assert.equal(bot.stored["(60, 64, 0)"], 67);
  assert.ok(walked.length && walked.every(w => w === "60,0"));
  assert.match(r.message, /put 67 items in "dumpchest"/);
});

test("openChest clicks the face it can see (raycast), with that face and cursor, and says why when the server doesn't answer", async () => {
  const { openChest } = require("../src/chest-open");
  const chest = { name: "chest", position: new Vec3(3, 64, 0) };
  const bot = { entity: { position: new Vec3(0, 64, 0), eyeHeight: 1.62 }, blockAt: p => (p.x === 3 && p.y === 64 && p.z === 0 ? chest : { name: "air", boundingBox: "empty" }),
    world: { raycast: (from, dir, range) => ({ position: new Vec3(3, 64, 0), face: 4, intersect: new Vec3(3, 64.5, 0.5) }) },
    lookAt: async () => {}, closeWindow() {}, clearControlStates() {} };
  let args = null;
  bot.openContainer = async (b, dir, cursor) => { args = { b, dir, cursor }; return { title: "dumpchest" }; };
  const w = await openChest(bot, new Vec3(3, 64, 0), {});
  assert.equal(w.title, "dumpchest");
  assert.deepEqual([args.dir.x, args.dir.y, args.dir.z], [-1, 0, 0]);
  assert.ok(args.cursor.x === 0 && args.cursor.y === 0.5);
  const says = [];
  bot.openContainer = () => new Promise(() => {});
  const realSet = global.setTimeout;
  global.setTimeout = (fn, ms, ...a) => realSet(fn, Math.min(ms, 20), ...a);
  try { await assert.rejects(openChest(bot, new Vec3(3, 64, 0), { say: (t) => says.push(t) }), /didn't open: the server didn't open it/); }
  finally { global.setTimeout = realSet; }
  const alerts = says.filter(t => /didn't open/.test(t));
  assert.equal(alerts.length, 2); assert.match(alerts[0], /west face/);
});

test("named chest known: never walks off to other chests when dumpchest is full; skips a stale spot with no chest", async () => {
  const { dumpNear } = require("../src/trip");
  const bot = namedBot({ "2,64,0": "Other", "6,64,0": "dumpchest" });
  const realAt = bot.blockAt; bot.blockAt = p => (p.x === 1 ? { position: p, name: "stone" } : realAt(p));
  const said = [];
  const r = await dumpNear(bot, { cfg: namedCfg, goals, keep: () => false, walk: async () => {}, say: t => said.push(t),
    namedChests: () => [{ x: 1, y: 64, z: 0, pri: 0 }, { x: 6, y: 64, z: 0, pri: 0 }] });
  assert.equal(bot.stored["(6, 64, 0)"], 72);
  assert.equal(bot.stored["(2, 64, 0)"] || 0, 0);
  assert.ok(said.some(t => /chest to use: 6, 64, 0/.test(t)));
});

test("holding while opening: dumping bots may hold a tool, enchanted book or empty hand; the storage bot stays strict", async () => {
  const { holdSafeItem } = require("../src/dropper");
  const mk = hotbar => { const slots = []; hotbar.forEach((it, q) => { slots[36 + q] = it; }); return { registry: { foodsByName: {} }, inventory: { slots }, quickBarSlot: 0, setQuickBarSlot(q) { this.quickBarSlot = q; } }; };
  const full = n => Array.from({ length: 9 }, (_, q) => ({ name: q === n ? "diamond_pickaxe" : "goat_horn", customName: q === n ? null : "seek" }));
  let bot = mk(full(4));
  await assert.rejects(holdSafeItem(bot), /no plain food or empty hotbar slot/);
  await holdSafeItem(bot, { relaxed: true }); assert.equal(bot.quickBarSlot, 4);
  bot = mk([{ name: "enchanted_book" }]); await holdSafeItem(bot, { relaxed: true }); assert.equal(bot.quickBarSlot, 0);
  bot = mk(Array.from({ length: 9 }, () => ({ name: "goat_horn", customName: "seek" })));
  await assert.rejects(holdSafeItem(bot, { relaxed: true }), /nothing safe to hold/);
});
