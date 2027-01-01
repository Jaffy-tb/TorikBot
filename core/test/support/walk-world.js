"use strict";
// A small Minecraft server for walking tests: an empty world the test builds a course in, and real
// bots that walk it. It answers like the game does where walking is concerned: a move into a solid
// block is taken back (a setback), blocks only go where nobody stands, and doors, gates and trapdoors
// open when used. It keeps count of setbacks, refused blocks, falls and the lowest place reached.
const net = require("node:net");
const mc = require("minecraft-protocol");
const mineflayer = require("mineflayer");
const { pathfinder, goals, Movements } = require("mineflayer-pathfinder");
const { Vec3 } = require("vec3");
const VERSION = process.env.TEST_VERSION || "26.1";
const FACES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];

async function createWorld({ size = 4, middle = [0, 0], build = () => {}, onPlace = null, hurts = false } = {}) {
  const registry = require("prismarine-registry")(VERSION);
  const Chunk = require("prismarine-chunk")(registry), Item = require("prismarine-item")(registry), Block = require("prismarine-block")(registry);
  const chunks = new Map(), v = new Vec3(0, 0, 0), blocks = new Map(), players = new Map();
  const col = (x, z) => chunks.get(`${x >> 4},${z >> 4}`);
  const sid = (x, y, z) => { const c = col(x, z); if (!c || y < -64 || y > 319) return 0; v.x = x & 15; v.y = y; v.z = z & 15; return c.getBlockStateId(v); };
  const at = (x, y, z) => { const s = sid(x, y, z); let b = blocks.get(s); if (!b) { b = Block.fromStateId(s, 0); b.props = b.getProperties(); blocks.set(s, b); } return b; };
  const stateOf = (name, props) => props ? Block.fromProperties(registry.blocksByName[name].id, props, 0).stateId : registry.blocksByName[name].defaultState;
  const set = (x, y, z, name, props) => {
    const c = col(x, z), s = typeof name === "number" ? name : stateOf(name, props); if (!c) return;
    v.x = x & 15; v.y = y; v.z = z & 15; c.setBlockStateId(v, s);
    for (const p of players.values()) p.c.write("block_change", { location: { x, y, z }, type: s });
  };
  const fill = (a, b, name, props) => { const s = stateOf(name, props); for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) set(x, y, z, s); };
  for (let cx = middle[0] - size; cx <= middle[0] + size; cx++) for (let cz = middle[1] - size; cz <= middle[1] + size; cz++) chunks.set(`${cx},${cz}`, new Chunk({ minY: -64, worldHeight: 384 }));
  build({ set, fill, at });

  const port = await new Promise(done => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version: VERSION, port, host: "127.0.0.1", validateChannelProtocol: false, maxPlayers: 50 });
  let ids = 1;
  // Does a player at p stand in something solid?
  const HALF = 0.2999;
  const inside = p => {
    for (let x = Math.floor(p.x - HALF); x <= Math.floor(p.x + HALF); x++) for (let y = Math.floor(p.y) - 1; y <= Math.floor(p.y + 1.8); y++) for (let z = Math.floor(p.z - HALF); z <= Math.floor(p.z + HALF); z++) {
      const b = at(x, y, z); if (b.boundingBox !== "block") continue;
      for (const s of b.shapes) if (p.x - HALF < x + s[3] - 1e-3 && p.x + HALF > x + s[0] + 1e-3 && p.y < y + s[4] - 1e-3 && p.y + 1.8 > y + s[1] + 1e-3 && p.z - HALF < z + s[5] - 1e-3 && p.z + HALF > z + s[2] + 1e-3) return true;
    }
    return false;
  };
  // Until the player confirms it, what it says about its place is from before, and doesn't count: as on a real server.
  const teleport = (p, q) => { p.pos = q.clone(); p.top = p.high = q.y; p.awaits = ids; p.c.write("position", { teleportId: ids++, x: q.x, y: q.y, z: q.z, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} }); };
  const wet = p => /water|bubble/.test(at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)).name) || /ladder|vine|scaffolding|water/.test(at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)).name);
  // hurts: falls cost health, by the game's rules (checked against a real server on 2026-12-31): three blocks are free,
  // water at the feet takes it all away, also with the very move that lands; a ladder only a move that ends in it.
  function fall(p, to, ground) {
    const b = at(Math.floor(to.x), Math.floor(to.y), Math.floor(to.z)), wade = [-0.299, 0.299].some(a => [-0.299, 0.299].some(c => at(Math.floor(to.x + a), Math.floor(to.y + 0.01), Math.floor(to.z + c)).name === "water"));
    if (wade || b.name === "ladder" && !ground) p.high = to.y;
    if (!ground) { p.high = Math.max(p.high ?? to.y, to.y); return; }
    const names = [0, -0.299, 0.299].flatMap(a => [0, -0.299, 0.299].map(c => at(Math.floor(to.x + a), Math.floor(to.y - 0.01), Math.floor(to.z + c)))).filter(q => q.shapes.length).map(q => q.name), under = names[0], hurt = Math.ceil(((p.high ?? to.y) - to.y - 3 - 1e-6) * (under === "hay_block" ? 0.2 : 1)); p.high = to.y;
    if (hurt > 0 && p.health > 0) { p.health = Math.max(0, p.health - hurt); p.hurt = (p.hurt || 0) + hurt; p.c.write("update_health", { health: p.health, food: 20, foodSaturation: 5 }); }
  }
  // A bucket on what the eyes see within 4.5 blocks: poured beside the face it hits, or into the block if that takes water; an empty one takes a source.
  function bucket(p, q) {
    const i = 36 + p.held, name = p.slots[i]?.name; if (name !== "water_bucket" && name !== "bucket") return;
    const yaw = q.rotation.x * Math.PI / 180, pitch = q.rotation.y * Math.PI / 180, d = new Vec3(-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)), eye = p.pos.offset(0, 1.62, 0); let last = null;
    for (let t = 0; t <= 4.5; t += 0.01) {
      const e = eye.plus(d.scaled(t)), c = e.floored(), b = at(c.x, c.y, c.z), solid = b.shapes.some(s => e.x >= c.x + s[0] && e.x <= c.x + s[3] && e.y >= c.y + s[1] && e.y <= c.y + s[4] && e.z >= c.z + s[2] && e.z <= c.z + s[5]);
      if (name === "bucket" ? b.name === "water" : solid) {
        if (name === "bucket") { set(c.x, c.y, c.z, "air"); p.scooped = (p.scooped || 0) + 1; }
        else { const into = "waterlogged" in b.props, to = into ? c : last; if (!to || onPlace && !onPlace(to.x, to.y, to.z)) return; if (into) set(c.x, c.y, c.z, b.name, { ...b.props, waterlogged: true }); else set(to.x, to.y, to.z, "water"); p.poured = (p.poured || 0) + 1; }
        p.slots[i] = new Item(registry.itemsByName[name === "bucket" ? "water_bucket" : "bucket"].id, 1); return sendSlots(p);
      }
      if (!solid) last = c;
    }
  }
  function moved(p, q) {
    if (p.awaits !== null) return;
    const to = new Vec3(q.x, q.y, q.z), ground = q.flags ? !!q.flags.onGround : !!q.onGround;
    if (hurts) fall(p, to, ground);
    if (inside(to) && !inside(p.pos)) { p.setbacks++; return teleport(p, p.pos); }
    p.walked += Math.hypot(to.x - p.pos.x, to.z - p.pos.z); p.pos = to; p.low = Math.min(p.low, to.y); p.log?.push([to.x, to.y, to.z]);
    if (ground || wet(to)) { const fell = p.top - to.y; if (!wet(to) && fell > 3.2) p.falls.push(Math.round(fell * 10) / 10); p.top = to.y; } else p.top = Math.max(p.top, to.y);
    if (to.y < 0) { p.void++; teleport(p, p.start); }
  }
  const sendSlots = p => p.c.write("window_items", { windowId: 0, stateId: 1, items: p.slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(null) });
  function use(p, q) {
    const l = q.location, b = at(l.x, l.y, l.z), f = FACES[q.direction], t = [l.x + f[0], l.y + f[1], l.z + f[2]];
    if (/_door$|_trapdoor$|_fence_gate$/.test(b.name) && !/^iron/.test(b.name) && !p.sneak) {
      p.opened++; const open = !b.props.open; set(l.x, l.y, l.z, b.name, { ...b.props, open });
      if (/_door$/.test(b.name)) { const y = b.props.half === "upper" ? l.y - 1 : l.y + 1, o = at(l.x, y, l.z); if (o.name === b.name) set(l.x, y, l.z, o.name, { ...o.props, open }); }
      return;
    }
    const item = p.slots[36 + p.held], kind = item && registry.blocksByName[item.name], there = at(...t);
    const body = [...players.values()].some(o => o.pos.x + 0.3 > t[0] && o.pos.x - 0.3 < t[0] + 1 && o.pos.z + 0.3 > t[2] && o.pos.z - 0.3 < t[2] + 1 && o.pos.y < t[1] + 1 && o.pos.y + 1.8 > t[1]);
    if (kind && there.boundingBox === "empty" && (!body || item.name === "ladder") && (!onPlace || onPlace(...t))) { set(...t, item.name, item.name === "ladder" ? { facing: ["", "", "north", "south", "west", "east"][q.direction], waterlogged: false } : undefined); p.placed++; p.slots[36 + p.held] = item.count > 1 ? new Item(item.type, item.count - 1) : null; }
    else { p.refused++; p.c.write("block_change", { location: { x: t[0], y: t[1], z: t[2] }, type: sid(...t) }); }
    p.c.write("block_change", { location: l, type: sid(l.x, l.y, l.z) }); sendSlots(p);
  }
  server.on("playerJoin", c => {
    const want = waiting.get(c.username) || { pos: new Vec3(0.5, 65, 0.5), items: [] };
    const p = { c, name: c.username, id: ids++, slots: Array(46).fill(null), held: 0, sneak: false, pos: want.pos.clone(), start: want.pos.clone(), top: want.pos.y, low: want.pos.y, walked: 0, setbacks: 0, refused: 0, placed: 0, opened: 0, dug: 0, health: 20, void: 0, falls: [] };
    want.items.forEach(([slot, name, count = 1]) => { p.slots[slot] = new Item(registry.itemsByName[name].id, count); });
    c.write("login", { ...registry.loginPacket, entityId: p.id });
    for (const [k, chunk] of chunks) { const [x, z] = k.split(",").map(Number); c.write("map_chunk", { x, z, groundUp: true, heightmaps: [], chunkData: chunk.dump(), blockEntities: [], ...chunk.dumpLight() }); }
    players.set(c.username, p);
    c.write("update_health", { health: 20, food: 20, foodSaturation: 5 }); teleport(p, p.pos); sendSlots(p);
    c.on("teleport_confirm", q => { if (q.teleportId === p.awaits) p.awaits = null; });
    c.on("position", q => moved(p, q)); c.on("position_look", q => moved(p, q));
    c.on("held_item_slot", q => { p.held = q.slotId; });
    c.on("player_input", q => { p.sneak = !!(q.inputs?.shift ?? q.inputs?.sneak); });
    c.on("block_dig", q => {
      const { x, y, z } = q.location, b = at(x, y, z);
      if ((q.status === 2 || (q.status === 0 && b.hardness === 0)) && b.boundingBox !== undefined && b.name !== "air") { set(x, y, z, "air"); p.dug++; }
      c.write("acknowledge_player_digging", { sequenceId: q.sequence });
    });
    c.on("use_item", q => { bucket(p, q); c.write("acknowledge_player_digging", { sequenceId: q.sequence }); });
    c.on("block_place", q => { use(p, q); c.write("acknowledge_player_digging", { sequenceId: q.sequence }); });
    c.on("window_click", q => { if (q.mode === 2) { const h = 36 + q.mouseButton, t = p.slots[h]; p.slots[h] = p.slots[q.slot]; p.slots[q.slot] = t; } sendSlots(p); });
    c.on("end", () => players.delete(c.username));
  });
  const waiting = new Map(), bots = [];
  // prepare(bot) runs right after the bot is made, as session.js does with a new connection.
  async function join(name, pos, { items = [], prepare = () => {} } = {}) {
    waiting.set(name, { pos, items });
    const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: name, version: VERSION, hideErrors: false });
    bot.loadPlugin(pathfinder); prepare(bot); bots.push(bot);
    await new Promise((ok, no) => { bot.once("spawn", ok); bot.once("error", no); bot.once("kicked", r => no(new Error(JSON.stringify(r)))); });
    await bot.waitForChunksToLoad?.();
    for (let i = 0; i < 40 && !bot.entity.onGround && !bot.entity.isInWater; i++) await new Promise(r => setTimeout(r, 50));
    return bot;
  }
  return { registry, set, fill, at, join, players, teleport, goals, Movements, close() { for (const b of bots) try { b.quit(); } catch {} server.close(); } };
}
// The rules session.js gives every bot.
function everydayRules(bot) {
  const m = new Movements(bot);
  m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; m.allowParkour = false; m.maxDropDown = 1;
  return m;
}
module.exports = { createWorld, everydayRules, VERSION, Vec3, goals, Movements };
