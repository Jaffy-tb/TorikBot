// A small pretend server with bots on it, for the tests: a flat stone floor, chests, mobs,
// dropped items, teleports with a warm-up, and an inventory made of the real window code.
// All names and coordinates here are made up.
const clock = require("./clock");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const Database = require("better-sqlite3");
const registry = require("prismarine-registry")("26.1");
const Item = require("prismarine-item")(registry);
const Window = require("prismarine-windows")(registry).Window;
const { RaycastIterator } = require("prismarine-world").iterators;
const { goals } = require("mineflayer-pathfinder");
const plugin = require("..");
const TICK = 50, FLOOR = 63;
const HOME = { x: 10, y: 64, z: 10 }, SPAWN = new Vec3(3000.5, 64, 3000.5);
const ARMOR_AT = { helmet: 5, chestplate: 6, leggings: 7, boots: 8 };
const kindOf = n => /_(helmet|chestplate|leggings|boots)$/.exec(n || "")?.[1];

// item("diamond_sword", { sharpness: 5, xp: 3, name: "...", used: 10, inside: [items] })
function item(name, more = {}, count = 1) {
  if (typeof more === "number") { count = more; more = {}; }
  const def = registry.itemsByName[name]; if (!def) throw new Error(`no item ${name}`);
  const { xp, name: called, used, inside, ...ench } = more, it = new Item(def.id, count), parts = [];
  if (Object.keys(ench).length) parts.push({ type: "enchantments", data: { enchantments: Object.entries(ench).map(([k, level]) => ({ id: registry.enchantmentsByName[k].id, level })) } });
  if (xp) parts.push({ type: "custom_data", data: { type: "compound", value: { PublicBukkitValues: { type: "compound", value: { "superenchants:xpboost": { type: "int", value: xp } } } } } });
  if (called) parts.push({ type: "custom_name", data: { type: "string", value: called } });
  if (used) parts.push({ type: "damage", data: used });
  if (inside) { parts.push({ type: "container", data: { contents: inside.filter(Boolean).map(i => ({ itemCount: i.count, itemId: i.type })) } }); }
  it.components = parts; it.componentMap = new Map(parts.map(c => [c.type, c])); it.removedComponents = [];
  if (inside) it.inside = inside;
  return it;
}

function createWorld({ settings = {}, storage = null, trusted = [], jobs = {}, counter = true } = {}) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE trusted_players(name TEXT); CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT DEFAULT 1)");
  const world = { db, blocks: new Map(), chests: new Map(), bots: new Map(), logs: [], notes: [], routes: new Map(), stats: { settingsReads: 0 }, version: 1 };
  world.put = (key, value) => { db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(key, JSON.stringify(value)); world.version++; };
  world.read = key => { const r = db.prepare("SELECT value FROM settings WHERE key=?").get(key); return r ? JSON.parse(r.value) : null; };
  for (const [k, v] of Object.entries(settings)) world.put(k, v);
  for (const n of trusted) db.prepare("INSERT INTO trusted_players VALUES(?)").run(n);
  const counted = { exec: s => db.exec(s), prepare(sql) {
    const st = db.prepare(sql), settingsSql = /FROM settings/.test(sql);
    return { get: (...a) => { if (settingsSql) world.stats.settingsReads++; return st.get(...a); }, all: (...a) => st.all(...a), run: (...a) => { world.version++; return st.run(...a); } };
  } };
  if (counter) Object.defineProperty(counted, "settingsVersion", { get: () => world.version });

  // ---- blocks ----
  const key = p => `${p.x},${p.y},${p.z}`;
  const make = (name, p) => {
    const def = registry.blocksByName[name] || registry.blocksByName.stone, empty = name === "air" || name === "water" || /torch|carpet/.test(name);
    return { name, position: p, type: def.id, metadata: 0, boundingBox: empty ? "empty" : "block", shapes: empty ? [] : [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}) };
  };
  world.setBlock = (x, y, z, name) => { const p = new Vec3(x, y, z); if (name === null) world.blocks.delete(key(p)); else world.blocks.set(key(p), make(name, p)); };
  world.loaded = () => true;
  world.blockAt = v => {
    const p = new Vec3(Math.floor(v.x), Math.floor(v.y), Math.floor(v.z));
    if (!world.loaded(p)) return null;
    return world.blocks.get(key(p)) || make(p.y <= FLOOR ? "stone" : "air", p);
  };
  const ray = (from, dir, range, stop) => {
    const it = new RaycastIterator(from, dir, range);
    for (let pos = it.next(); pos; pos = it.next()) {
      const b = world.blockAt(new Vec3(pos.x, pos.y, pos.z)); if (!b) continue;
      const hit = it.intersect(b.shapes, b.position);
      if (hit && (!stop || stop(b))) return Object.assign(b, { face: hit.face, intersect: hit.pos });
    }
    return null;
  };
  // A chest: title and what it holds.
  world.chest = (x, y, z, items = [], title = "Chest", block = "chest") => {
    world.setBlock(x, y, z, block);
    const slots = new Array(27).fill(null); items.forEach((it, i) => { slots[i] = it; });
    const c = { slots, title, opened: 0, names: () => slots.filter(Boolean).map(i => i.name) };
    world.chests.set(`${x},${y},${z}`, c); return c;
  };

  // ---- the program around the plugin ----
  const connects = [], shared = globalThis.TorikBotShared = { jobs };
  if (storage) shared.storage = storage;
  const route = method => (path, fn) => world.routes.set(`${method} ${path}`, fn);
  const ctx = {
    db: counted, log: (level, text) => world.logs.push({ level, text, t: Date.now() }),
    bots: { onConnect: fn => connects.push(fn), list: () => [...world.bots.values()].map(b => ({ id: b.id, name: b.name, username: b.username, state: { status: "online" }, storageBot: !!b.isStorage })), notify: (id, text, kind) => world.notes.push({ id, text, kind, t: Date.now() }), isStorageBot: id => !!world.bots.get(id)?.isStorage },
    bot: { goals }, tasks: { busy: () => false },
    http: { get: route("GET"), put: route("PUT"), post: route("POST") }
  };
  plugin.init(ctx);
  world.shared = shared; world.combat = shared.combat; world.ctx = ctx;
  world.request = async (method, path, id, body) => {
    const fn = world.routes.get(`${method} ${path}`); let status = 200, sent;
    const res = { status(s) { status = s; return res; }, json(d) { sent = d; return res; } };
    await fn({ params: { id: String(id) }, body, query: {} }, res);
    return { status, body: sent };
  };
  world.overview = async id => (await world.request("GET", "/combat")).body.bots.find(b => b.id === id);
  world.logged = re => world.logs.filter(l => re.test(l.text));
  world.told = re => world.notes.filter(n => re.test(n.text));
  world.connect = (options = {}) => {
    const old = world.bots.get(options.id ?? 7);
    const bot = createBot(world, { id: 7, ...options, ...(old && options.keep ? { from: old } : {}) }, ray);
    world.bots.set(bot.id, bot);
    require("../src/core-lib")("containers").install(bot, bot.id);
    if (!options.bare) for (const fn of connects) fn(bot, { id: bot.id, name: bot.name });
    bot.emit("health"); bot.emit("spawn");
    return bot;
  };
  world.close = () => { for (const b of world.bots.values()) b.leave(); plugin.shutdown(); clock.clear(); db.close(); delete globalThis.TorikBotShared; };
  return world;
}

let entityIds = 100;
function createBot(world, o, ray) {
  const bot = new EventEmitter(); bot.setMaxListeners(100);
  const at = o.at ? new Vec3(...o.at) : new Vec3(HOME.x + 0.5, 64, HOME.z + 0.5);
  Object.assign(bot, { id: o.id, name: o.name || `Bot ${o.id}`, username: o.username || `TestBot${o.id}`, isStorage: !!o.storageBot, registry, game: { dimension: "overworld", gameMode: "survival" }, players: {}, health: 20, food: 20, quickBarSlot: 0, currentWindow: null,
    physics: { gravity: 0.08 }, chats: [], attacks: [], swings: 0, clicks: [], looks: [], packets: [], uses: [], homeAt: new Vec3(HOME.x + 0.5, 64, HOME.z + 0.5), teleportMs: 3000, teleportsWork: () => true });
  bot.entity = { id: ++entityIds, type: "player", name: "player", username: bot.username, position: at, velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8, width: 0.6, eyeHeight: 1.62, yaw: 0, pitch: 0, isValid: true, metadata: [], equipment: [] };
  bot.entities = { [bot.entity.id]: bot.entity };
  bot.inventory = new Window(0, "minecraft:inventory", "Inventory", 46, { start: 9, end: 44 }, 0);
  const inv = bot.inventory;
  Object.defineProperty(bot, "heldItem", { get: () => inv.slots[36 + bot.quickBarSlot] || null });
  bot.supportFeature = f => f === "stateIdUsed";
  bot._syncWindow = async () => {};
  bot._client = Object.assign(new EventEmitter(), { write: (name, data) => {
    bot.packets.push({ name, data });
    if (name === "block_dig" && data.status === 6 && !bot.refuse?.("swap")) { const h = 36 + bot.quickBarSlot, a = inv.slots[h], b = inv.slots[45]; inv.updateSlot(h, b); inv.updateSlot(45, a); }
  } });
  (o.items || []).forEach((it, i) => { if (it) inv.updateSlot(o.items.length <= 9 ? 36 + i : 9 + i, it); });
  for (const it of o.worn || []) inv.updateSlot(it.name === "elytra" ? 6 : ARMOR_AT[kindOf(it.name)], it);
  if (o.offhand) inv.updateSlot(45, o.offhand);
  if (o.from) { for (let i = 0; i < 46; i++) if (o.from.inventory.slots[i]) inv.updateSlot(i, o.from.inventory.slots[i]); bot.homeAt = o.from.homeAt; }

  // ---- hands and windows ----
  bot.setQuickBarSlot = i => { bot.quickBarSlot = i; };
  bot.has = name => { const n = {}; for (let i = 5; i < 46; i++) if (inv.slots[i]) n[inv.slots[i].name] = (n[inv.slots[i].name] || 0) + inv.slots[i].count; return name ? n[name] || 0 : n; };
  bot.give = it => {
    for (let i = 9; i < 45; i++) { const s = inv.slots[i]; if (s && s.name === it.name && s.count + it.count <= s.stackSize && !it.components.length && !s.components.length) { s.count += it.count; inv.updateSlot(i, s); return true; } }
    for (const i of [36, 37, 38, 39, 40, 41, 42, 43, 44, ...Array.from({ length: 27 }, (_, k) => 9 + k)]) if (!inv.slots[i]) { inv.updateSlot(i, it); return true; }
    return false;
  };
  bot.clickWindow = async (slot, mouseButton, mode) => {
    const w = bot.currentWindow || inv, it = w.slots[slot];
    bot.clicks.push({ slot, mouseButton, mode, item: it?.name });
    if (bot.refuse?.("click", { mode, item: it })) return;
    if (w === inv && mode === 1 && it && kindOf(it.name) && !inv.slots[ARMOR_AT[kindOf(it.name)]]) { inv.updateSlot(slot, null); inv.updateSlot(ARMOR_AT[kindOf(it.name)], it); return; }
    w.acceptClick({ slot, mouseButton, mode, item: it });
  };
  bot.activateItem = () => {
    const it = bot.heldItem; bot.uses.push(it?.name);
    if (bot.refuse?.("use", it)) return;
    if (it && kindOf(it.name)) { const k = ARMOR_AT[kindOf(it.name)], was = inv.slots[k]; inv.updateSlot(k, it); inv.updateSlot(36 + bot.quickBarSlot, was); }
    if (it?.name === "water_bucket") { const p = bot.entity.position; world.setBlock(Math.floor(p.x), 64, Math.floor(p.z), "water"); inv.updateSlot(36 + bot.quickBarSlot, item("bucket")); }
    else if (it?.name === "bucket") { const w = [...world.blocks.values()].find(b => b.name === "water"); if (w) { world.setBlock(w.position.x, w.position.y, w.position.z, null); inv.updateSlot(36 + bot.quickBarSlot, item("water_bucket")); } }
  };
  bot.deactivateItem = () => {};
  bot.equip = async it => {
    let i = [...Array(9).keys()].find(k => inv.slots[36 + k]?.name === it.name);
    if (i === undefined) { i = [...Array(9).keys()].find(k => !inv.slots[36 + k]) ?? 8; const from = inv.slots.findIndex((s, k) => k >= 9 && s?.name === it.name); const a = inv.slots[from], b = inv.slots[36 + i]; inv.updateSlot(from, b); inv.updateSlot(36 + i, a); }
    bot.quickBarSlot = i;
  };
  bot.openBlock = async block => {
    const c = world.chests.get(`${block.position.x},${block.position.y},${block.position.z}`);
    if (!c || c.stuck) throw new Error("nothing opened");
    await new Promise(r => setTimeout(r, 100));
    const w = new Window(++entityIds, "minecraft:generic_9x3", c.title, 63, { start: 27, end: 62 });
    c.slots.forEach((it, i) => { if (it) { it.slot = i; w.slots[i] = it; } });
    for (let i = 9; i < 45; i++) if (inv.slots[i]) { const it = inv.slots[i]; w.slots[i + 18] = Object.assign(Object.create(Object.getPrototypeOf(it)), it, { slot: i + 18 }); }
    w.chest = c; c.opened++; bot.currentWindow = w; bot.emit("windowOpen", w);
    return w;
  };
  bot.openContainer = (...a) => bot.openBlock(...a);
  bot.closeWindow = w => {
    if (!w || bot.currentWindow !== w) return;
    bot.currentWindow = null;
    for (let i = 0; i < 27; i++) w.chest.slots[i] = w.slots[i];
    for (let i = 9; i < 45; i++) { const it = w.slots[i + 18], old = inv.slots[i]; if (it && old && old.name === it.name && old.count === it.count && JSON.stringify(old.components) === JSON.stringify(it.components)) continue; if (it || old) inv.updateSlot(i, it ? Object.assign(Object.create(Object.getPrototypeOf(it)), it) : null); }
    bot.emit("windowClose", w);
  };

  // ---- the world around it ----
  bot.blockAt = world.blockAt;
  bot.world = { raycast: ray };
  bot.findBlocks = ({ matching, maxDistance = 16, count = 1 }) => {
    const ids = Array.isArray(matching) ? new Set(matching) : null, me = bot.entity.position;
    return [...world.blocks.values()].filter(b => (ids ? ids.has(b.type) : typeof matching === "function" ? matching(b) : b.type === matching) && b.position.distanceTo(me) <= maxDistance)
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me)).slice(0, count).map(b => b.position);
  };
  bot.dig = async block => {
    bot.targetDigBlock = block; let stop;
    try { await new Promise((ok, no) => { stop = () => no(new Error("Digging aborted")); bot.stopDigging = stop; setTimeout(ok, o.digMs || 400); }); } finally { bot.targetDigBlock = null; bot.stopDigging = () => {}; }
    if (bot.refuse?.("dig", block)) throw new Error("the server put the block back");
    const p = block.position, k = `${p.x},${p.y},${p.z}`, c = world.chests.get(k);
    world.setBlock(p.x, p.y, p.z, null); world.chests.delete(k); (bot.dug ||= []).push(block.name);
    if (/shulker_box$/.test(block.name)) { const left = c.slots.filter(Boolean); bot.drop(item(block.name, left.length ? { inside: left } : {}), p.offset(0.5, 0, 0.5)); }
  };
  bot.stopDigging = () => {};
  bot.placeBlock = async (under, face) => {
    const it = bot.heldItem, p = under.position.plus(face);
    if (bot.refuse?.("place", p)) return;
    if (/shulker_box$/.test(it.name)) { world.chest(p.x, p.y, p.z, it.inside || [], "Shulker Box", it.name); (bot.placed ||= []).push(p); inv.updateSlot(36 + bot.quickBarSlot, null); }
  };
  bot.toss = async () => {};
  bot.look = async (yaw, pitch) => { bot.looks.push({ yaw, pitch }); };
  bot.lookAt = async p => { bot.looks.push(p); };
  bot.swingArm = () => { bot.swings++; };
  bot.attack = e => {
    bot.attacks.push({ e, name: e.name, t: Date.now(), held: bot.heldItem?.name });
    if (e.hp !== undefined && --e.hp <= 0) { bot.emit("entityDead", e); bot.remove(e); }
  };

  // ---- creatures and dropped items ----
  bot.spawnMob = (name, x, y, z, more = {}) => {
    const def = registry.entitiesByName[name], { tag, meta = {}, ...rest } = more, metadata = [];
    const set = (k, v) => { const i = def.metadataKeys.indexOf(k); if (i < 0) throw new Error(`${name} has no ${k}`); metadata[i] = v; };
    if (tag) set("custom_name", { type: "string", value: tag });
    for (const [k, v] of Object.entries(meta)) set(k, v);
    const e = { id: ++entityIds, name, type: def.type, kind: def.category, height: def.height, width: def.width, position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), metadata, equipment: [], isValid: true, ...rest };
    bot.entities[e.id] = e; bot.emit("entitySpawn", e); return e;
  };
  bot.spawnPlayer = (username, x, y, z, gamemode = 0) => {
    bot.players[username] = { username, gamemode };
    const e = { id: ++entityIds, name: "player", type: "player", username, height: 1.8, width: 0.6, position: new Vec3(x, y, z), metadata: [], equipment: [], isValid: true };
    bot.entities[e.id] = e; bot.emit("entitySpawn", e); return e;
  };
  bot.remove = e => { e.isValid = false; delete bot.entities[e.id]; bot.emit("entityGone", e); };
  bot.drop = (it, p) => { const e = { id: ++entityIds, name: "item", type: "other", height: 0.25, width: 0.25, position: p.clone(), metadata: [], isValid: true, getDroppedItem: () => it, stack: it }; bot.entities[e.id] = e; bot.emit("entitySpawn", e); return e; };

  // ---- moving ----
  let walking = null;
  const pf = bot.pathfinder = { goal: null, movements: null, goals: [], walks: 0, noPath: () => false,
    setMovements: m => { pf.movements = m; }, isMoving: () => !!walking,
    setGoal(goal, dynamic) { const w = walking; walking = null; pf.goal = goal; pf.dynamic = !!dynamic; pf.goals.push(goal); w?.no(Object.assign(new Error("The goal was changed before it could be completed!"), { name: "GoalChanged" })); },
    goto: goal => new Promise((ok, no) => {
      if (pf.noPath(goal)) { setTimeout(() => no(new Error("No path to the goal!")), 200); return; }
      pf.setGoal(null); pf.goal = goal; pf.walks++;
      const to = findSpot(goal); if (!to) { setTimeout(() => no(new Error("No path to the goal!")), 200); return; }
      walking = { to, ok, no };
    }) };
  class Moves { constructor(b) { this.bot = b; this.canDig = true; } }
  pf.movements = new Moves(bot);
  const stands = p => world.blockAt(p)?.boundingBox === "empty" && world.blockAt(p.offset(0, 1, 0))?.boundingBox === "empty" && world.blockAt(p.offset(0, -1, 0))?.boundingBox === "block";
  function findSpot(goal) {
    const me = bot.entity.position.floored(), from = goal.x !== undefined && goal.z !== undefined ? new Vec3(goal.x, goal.y ?? 64, goal.z) : me, found = [];
    for (let x = -22; x <= 22; x++) for (let z = -22; z <= 22; z++) for (let y = -2; y <= 2; y++) { const p = from.offset(x, y, z); if (goal.isEnd(p) && stands(p)) found.push(p); }
    return found.sort((a, b) => a.distanceTo(me) - b.distanceTo(me))[0]?.offset(0.5, 0, 0.5);
  }
  bot.clearControlStates = () => {}; bot.setControlState = () => {};
  function step() {
    const p = bot.entity.position;
    if (walking) {
      const way = walking.to.minus(p), d = way.norm();
      if (d <= 0.25) { p.update(walking.to); const w = walking; walking = null; pf.goal = null; w.ok(); }
      else p.add(way.scaled(0.25 / d));
      bot.moved = Date.now();
    }
    for (const e of Object.values(bot.entities)) if (e.name === "item" && Math.hypot(e.position.x - p.x, e.position.z - p.z) < 1.3 && Math.abs(e.position.y - p.y) < 2 && bot.give(e.stack)) bot.remove(e);
    bot.emit("physicsTick");
  }
  const ticker = setInterval(() => { if (bot.entity && bot.health > 0) step(); }, TICK);
  bot.jump = to => { bot.entity.position = to.clone(); bot.emit("forcedMove"); };

  // ---- the server ----
  const places = { "/home": () => bot.homeAt, "/spawn": () => SPAWN, "/rtp": () => { bot.trips = (bot.trips || 0) + 1; return new Vec3(20000.5 + bot.trips * 1000, 64, -9000.5); } };
  bot.chat = text => {
    bot.chats.push(text); bot.sent ||= []; bot.sent.push({ text, t: Date.now() });
    const to = places[text]; if (!to) return;
    // A warm-up by default: moving or a hit cancels it. bot.warmup(text) false = instant, like /rtp
    // on some servers (2.0.2 tests); teleportMs may be a number or a function of the command.
    const asked = Date.now(), ms = typeof bot.teleportMs === "function" ? bot.teleportMs(text) : bot.teleportMs, still = bot.warmup ? bot.warmup(text) : true;
    setTimeout(() => { if (!bot.left && bot.health > 0 && (!still || (!(bot.moved > asked) && !(bot.hurtAt > asked))) && bot.teleportsWork(text)) bot.jump(to()); }, ms);
  };
  bot.hurt = (to, by = undefined) => { bot.health = to; bot.hurtAt = Date.now(); bot.emit("entityHurt", bot.entity, by); bot.emit("health"); };
  bot.heal = to => { bot.health = to; bot.emit("health"); };
  bot.die = ({ respawnAt = SPAWN, keep = () => false } = {}) => {
    const p = bot.entity.position.clone(); bot.health = 0; walking?.no(new Error("died")); walking = null; bot.emit("health"); bot.emit("death");
    if (bot.currentWindow) { const w = bot.currentWindow; bot.currentWindow = null; bot.emit("windowClose", w); }
    const out = [];
    for (let i = 5; i < 46; i++) if (inv.slots[i]) { const it = inv.slots[i]; inv.updateSlot(i, null); if (!keep(it)) out.push(it); }
    const lying = out.map((it, i) => bot.drop(it, p.offset((i % 3) - 1, 0, Math.floor(i / 3) % 3 - 1)));
    setTimeout(() => { if (bot.left) return; bot.health = 20; bot.food = 20; bot.entity.position = respawnAt.clone(); bot.emit("health"); bot.emit("spawn"); bot.emit("forcedMove"); }, 500);
    return lying;
  };
  bot.say = (text, position = "system") => bot.emit("messagestr", text, position);
  bot.leave = () => { if (bot.left) return; bot.left = true; clearInterval(ticker); bot.emit("end"); };
  return bot;
}
const wait = clock.pass;
module.exports = { createWorld, item, wait, clock, registry, goals, HOME, SPAWN, Vec3, plugin };
