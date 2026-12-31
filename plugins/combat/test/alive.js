// A real Mineflayer bot on Gathering's small test server, with what that server leaves out: a body
// that runs out of air, suffocates, burns and is hit by mobs, told to the bot the way a real server
// does. Places and names are made up. null when the Gathering plugin isn't next to this one.
const path = require("node:path");
const Database = require("better-sqlite3");
const { Vec3 } = require("vec3");
const lib = require("../src/core-lib");
let createServer = null;
try { ({ createWorld: createServer } = require(path.join(__dirname, "../../gathering/test/support/server"))); } catch {}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ghosts: blocks only the server knows about, { "x,y,z": name }.
async function live({ settings = {}, jobs = {}, ghosts = {}, quietDamage = false, prepare = () => {}, ...world }) {
  lib("home");
  const w = await createServer({ ...world, build: b => { world.build?.(b); } }), { bot, registry, log } = w;
  prepare(bot);   // what core adds to a bot before the plugins see it
  const db = new Database(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE trusted_players(name TEXT); CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT DEFAULT 1)");
  for (const [k, v] of Object.entries(settings)) db.prepare("INSERT INTO settings VALUES(?,?)").run(k, JSON.stringify(v));
  const lines = [], connects = [], shared = globalThis.TorikBotShared = { jobs };
  const plugin = require("..");
  plugin.init({ db, log: (level, text) => lines.push(text), bots: { onConnect: f => connects.push(f), list: () => [{ id: 1, name: "Bot 1", username: "tester", state: { status: "online" } }], notify() {}, isStorageBot: () => false }, bot: { goals: w.goals }, tasks: { busy: () => false }, http: { get() {}, put() {}, post() {} } });
  const client = Object.values(w.server.clients)[0];
  const types = registry.loginPacket.dimensionCodec["minecraft:damage_type"].entries.map(e => e.key.replace("minecraft:", ""));
  for (const f of connects) f(bot, { id: 1, name: "Bot 1" });
  if (!quietDamage) bot._client.emit("registry_data", registry.loginPacket.dimensionCodec["minecraft:damage_type"]);
  bot.emit("spawn");

  const s = { air: 300, fire: 0, n: 0, hurt: [], sent: 300, burning: false, dead: false, mobs: [], wallAt: 0, hitAt: -99, hitBy: 0, over: false };
  const solid = n => !!n && registry.blocksByName[n].boundingBox === "block" && !/glass|leaves|slab|stairs|chest|farmland|ice$/.test(n);
  const real = (x, y, z) => ghosts[`${x},${y},${z}`] || w.get(x, y, z);
  function damage(type, amount, by = 0) {
    // Half a second of rest after a hit, in which only a harder one counts.
    if (s.dead || (s.n - s.hitAt < 10 && amount <= s.hitBy)) return;
    if (s.n - s.hitAt < 10) { const more = amount - s.hitBy; s.hitBy = amount; amount = more; } else { s.hitAt = s.n; s.hitBy = amount; }
    s.hurt.push({ type, t: Date.now() });
    if (!quietDamage) client.write("damage_event", { entityId: 1, sourceTypeId: types.indexOf(type), sourceCauseId: by ? by + 1 : 0, sourceDirectId: by ? by + 1 : 0 });
    const h = Math.max(0, log.health - amount); w.health(h); if (!h) s.dead = true;
  }
  // A sprinting player under water swims lying flat, until he stops sprinting or is out of the water: his eyes are 0.4 up.
  client.on("entity_action", p => { if (/sprinting$/.test(p.actionId)) s.sprints = p.actionId === "start_sprinting"; });
  const wetCell = (p, up) => /water|kelp|seagrass/.test(real(Math.floor(p.x), Math.floor(p.y + up), Math.floor(p.z)) || "");
  const flags = () => client.write("entity_metadata", { entityId: 1, metadata: [{ key: 0, type: "byte", value: s.burning ? 1 : 0 }, { key: 1, type: "int", value: Math.max(0, s.air) }] });
  function tick() {
    s.n++; const p = log.pos, x = Math.floor(p.x), z = Math.floor(p.z), eye = p.y + ((s.swims = !!s.sprints && wetCell(p, 0) && (s.swims || wetCell(p, 1.62))) ? 0.4 : 1.62), head = real(x, Math.floor(eye), z);
    if (/water|kelp|seagrass/.test(head || "")) { s.air--; if (s.air <= -20) { s.air = 0; damage("drown", 2); } } else s.air = Math.min(300, s.air + 4);
    // The eyes are a small box, as wide as four fifths of the body.
    const inWall = [-0.24, 0.24].some(a => [-0.24, 0.24].some(b => solid(real(Math.floor(p.x + a), Math.floor(eye), Math.floor(p.z + b)))));
    if (inWall && s.n - s.wallAt >= 10) { s.wallAt = s.n; damage("in_wall", 1); }
    const touch = [0, 1].map(d => real(x, Math.floor(p.y + 0.01) + d, z));
    if (touch.includes("lava")) { s.fire = 300; if (s.n % 10 === 0) damage("lava", 4); }
    else if (touch.includes("fire")) { s.fire = Math.max(s.fire, 160); if (s.n % 10 === 0) damage("in_fire", 1); }
    else if (bot.entity.onGround && real(x, Math.floor(p.y - 0.2), z) === "magma_block" && !bot.controlState.sneak) { if (s.n % 10 === 0) damage("hot_floor", 1); }
    else if (touch.some(n => /water/.test(n || ""))) s.fire = 0;
    if (s.fire > 0 && s.fire-- % 20 === 0) damage("on_fire", 1);
    const burning = s.fire > 0, shown = Math.round(s.air / 15);
    if (burning !== s.burning || shown !== s.sent) { s.burning = burning; s.sent = shown; flags(); }
    for (const m of s.mobs) if (!m.gone) m.tick();
  }
  const clock = setInterval(() => { if (!s.over) try { tick(); } catch (e) { s.error = e; } }, 50);

  let ids = 500;
  // A mob that walks to the bot and hits it once a second. It ends after `hp` damage.
  s.spawnMob = (name, x, y, z, { hp = 20, reach = 1.6, speed = 0.115, power = 3 } = {}) => {
    const def = registry.entitiesByName[name], id = ++ids, m = { id, name, hp, at: new Vec3(x + 0.5, y, z + 0.5), hitAt: 0, struck: 0, gone: false, angry: true };
    const zero = { velocityX: 0, velocityY: 0, velocityZ: 0, velocity: { x: 0, y: 0, z: 0 } };
    client.write("spawn_entity", { entityId: id, objectUUID: "00000000-0000-4000-8000-" + String(id).padStart(12, "0"), type: def.id, x: m.at.x, y, z: m.at.z, pitch: 0, yaw: 0, headPitch: 0, objectData: 0, ...zero });
    m.tick = () => {
      if (s.dead || !m.angry) return;
      const d = log.pos.minus(m.at), flat = Math.hypot(d.x, d.z);
      if (flat > reach - 0.4 && flat < 24) {
        const k = Math.min(speed, flat) / flat, dx = Math.round(d.x * k * 4096), dz = Math.round(d.z * k * 4096), nx = m.at.x + dx / 4096, nz = m.at.z + dz / 4096;
        if (!solid(w.get(Math.floor(nx), Math.floor(m.at.y), Math.floor(nz)))) { m.at.x = nx; m.at.z = nz; client.write("rel_entity_move", { entityId: id, dX: dx, dY: 0, dZ: dz, onGround: true }); }
      }
      if (flat <= reach && Math.abs(d.y) < 2 && s.n - m.hitAt >= 20) { m.hitAt = s.n; damage("mob_attack", power, id); }
    };
    s.mobs.push(m); return m;
  };
  const struck = p => {
    const m = s.mobs.find(e => e.id === (p.target ?? p.entityId) && !e.gone); if (!m || (p.mouse !== undefined && p.mouse !== 1)) return;
    m.struck++; m.hp -= /sword|axe$/.test(w.slots[36 + (log.held || 0)]?.name || "") ? 6 : 1;
    if (m.hp <= 0) { m.gone = true; client.write("entity_destroy", { entityIds: [m.id] }); }
  };
  // Buckets, for a bot that looks straight down: water where it stands, and up again.
  s.poured = 0; s.scooped = 0;
  client.on("use_item", () => {
    const k = 36 + (log.held || 0), it = w.slots[k]?.name, p = log.pos.floored(); if (log.pitch < 60 || (it !== "water_bucket" && it !== "bucket")) return;
    const water = w.get(p.x, p.y, p.z) === "water"; if (water === (it === "water_bucket")) return;
    w.set(p.x, p.y, p.z, water ? "air" : "water"); w.slots[k] = new w.Item(registry.itemsByName[water ? "water_bucket" : "bucket"].id, 1); s[water ? "scooped" : "poured"]++; w.sendSlots();
  });
  client.on("use_entity", struck); client.on("attack", struck);   // a packet of its own from 26.1 on
  return { ...w, s, lines, shared, combat: shared.combat, client, damage, sleep,
    // Runs for so many seconds, or until the bot is dead or fn says so.
    async until(seconds, fn = () => false) { for (const end = Date.now() + seconds * 1000; Date.now() < end && !s.dead;) { if (await fn()) return true; await sleep(50); } if (s.error) throw s.error; return false; },
    end() { s.over = true; clearInterval(clock); try { plugin.shutdown?.(); } catch {} bot.removeAllListeners("error"); bot.on("error", () => {}); w.close(); db.close(); delete globalThis.TorikBotShared; } };
}
module.exports = { live: createServer ? live : null, sleep, Vec3 };
