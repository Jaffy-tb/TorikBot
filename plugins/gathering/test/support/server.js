// A tiny Minecraft server for tests: a flat piece of world, one real bot connected to it, and
// the real pathfinder. It answers digs like a server does (acknowledgement and block change),
// drops items, lets the bot pick them up, and understands /home and /rtp.
const net = require("node:net");
const mc = require("minecraft-protocol");
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const { Vec3 } = require("vec3");

const VERSION = process.env.TEST_VERSION || "1.21.4";
async function createWorld({ build = () => {}, spawn = new Vec3(8, 65, 8), size = 3, items = [], silentDigs = false, chests = {}, home = null, rtp = null } = {}) {
  const registry = require("prismarine-registry")(VERSION);
  const Chunk = require("prismarine-chunk")(registry), Item = require("prismarine-item")(registry);
  const chunks = new Map(), chunkOf = (x, z) => chunks.get(`${x >> 4},${z >> 4}`);
  const id = n => registry.blocksByName[n].defaultState;
  const set = (x, y, z, name) => { const c = chunkOf(x, z); if (c) c.setBlockStateId(new Vec3(x & 15, y, z & 15), id(name)); };
  const get = (x, y, z) => { const c = chunkOf(x, z); return c ? registry.blocksByStateId[c.getBlockStateId(new Vec3(x & 15, y, z & 15))].name : null; };
  for (let cx = -size; cx <= size; cx++) for (let cz = -size; cz <= size; cz++) {
    const c = new Chunk({ minY: -64, worldHeight: 384 });
    const p = new Vec3(0, 0, 0);
    for (p.x = 0; p.x < 16; p.x++) for (p.z = 0; p.z < 16; p.z++) for (p.y = 40; p.y <= 64; p.y++) c.setBlockStateId(p, id(p.y === 40 ? "bedrock" : p.y === 64 ? "grass_block" : p.y > 60 ? "dirt" : "stone"));
    chunks.set(`${cx},${cz}`, c);
  }
  build({ set, get, fill: (a, b, n) => { for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) set(x, y, z, n); } });

  const port = await new Promise(done => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version: VERSION, port, host: "127.0.0.1", validateChannelProtocol: false });
  const log = { chat: [], broken: [], tossed: 0, pos: spawn.clone() };
  let client = null, entity = 100, silent = silentDigs;
  const drops = new Map(), slots = Array(46).fill(null);
  items.forEach(([slot, name, count = 1]) => { slots[slot] = new Item(registry.itemsByName[name].id, count); });
  const sendSlots = () => client.write("window_items", { windowId: 0, stateId: 1, items: slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(null) });
  let tp = 1;
  const teleport = p => { log.pos = p.clone(); client.write("position", { teleportId: tp++, x: p.x + 0.5, y: p.y, z: p.z + 0.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} }); };
  function change(x, y, z, name) { set(x, y, z, name); client.write("block_change", { location: { x, y, z }, type: id(name) }); }
  function drop(x, y, z, name, count = 1) {
    const e = { id: ++entity, name, count, x: x + 0.5, y: y + 0.1, z: z + 0.5, at: Date.now() }; drops.set(e.id, e);
    client.write("spawn_entity", { entityId: e.id, objectUUID: "00000000-0000-4000-8000-" + String(e.id).padStart(12, "0"), type: registry.entitiesByName.item.id, x: e.x, y: e.y, z: e.z, pitch: 0, yaw: 0, headPitch: 0, objectData: 0, velocityX: 0, velocityY: 0, velocityZ: 0, velocity: { x: 0, y: 0, z: 0 } });
    client.write("entity_metadata", { entityId: e.id, metadata: [{ key: 8, type: "item_stack", value: Item.toNotch(new Item(registry.itemsByName[name].id, count)) }] });
  }
  const settle = setInterval(() => {      // drops fall, and are picked up
    if (!client) return;
    for (const e of drops.values()) {
      let y = Math.floor(e.y); while (y > 41 && registry.blocksByName[get(Math.floor(e.x), y - 1, Math.floor(e.z))].boundingBox === "empty") y--;
      e.y = y + 0.1;
      if (Date.now() - e.at < 500 || Math.abs(log.pos.x - e.x) > 1.4 || Math.abs(log.pos.z - e.z) > 1.4 || e.y - log.pos.y > 2 || log.pos.y - e.y > 1.2) continue;
      let slot = slots.findIndex((i, s) => s >= 9 && s < 45 && i?.name === e.name && i.count + e.count <= 64);
      if (slot < 0) slot = slots.findIndex((i, s) => s >= 9 && s < 45 && !i); if (slot < 0) continue;
      slots[slot] = new Item(registry.itemsByName[e.name].id, (slots[slot]?.count || 0) + e.count);
      client.write("collect", { collectedEntityId: e.id, collectorEntityId: 1, pickupItemCount: e.count });
      client.write("entity_destroy", { entityIds: [e.id] }); drops.delete(e.id); sendSlots();
    }
  }, 100);

  server.on("playerJoin", c => {
    client = c;
    c.write("login", { ...registry.loginPacket, entityId: 1 });
    for (const [k, chunk] of chunks) {
      const [x, z] = k.split(",").map(Number);
      const light = chunk.dumpLight();
      c.write("map_chunk", { x, z, groundUp: true, heightmaps: registry.version[">="]("1.21.5") ? [] : { type: "compound", name: "", value: {} }, chunkData: chunk.dump(), blockEntities: [], ...light });
    }
    c.write("update_health", { health: 20, food: 20, foodSaturation: 5 });
    teleport(spawn); sendSlots();
    const moved = p => { log.pos = new Vec3(p.x, p.y, p.z); };
    c.on("position", moved); c.on("position_look", moved);
    c.on("block_dig", p => {
      const { x, y, z } = p.location, name = get(x, y, z);
      if (p.status === 3 || p.status === 4) return;
      if (silent) return;
      const instant = p.status === 0 && registry.blocksByName[name]?.hardness === 0;
      if ((p.status === 2 || instant) && name && name !== "air") {
        change(x, y, z, "air"); log.broken.push(name);
        const d = registry.blocksByName[name].drops?.[0]; if (d !== undefined) drop(x, y, z, registry.items[d].name);
      }
      c.write("acknowledge_player_digging", { sequenceId: p.sequence });
    });
    // Chests: { "x,y,z": [27 slots] }. Opening, shift-clicks both ways, closing.
    let open = null;
    const sendChest = () => c.write("window_items", { windowId: 5, stateId: 1, items: [...open, ...slots.slice(9, 45)].map(i => Item.toNotch(i || null)), carriedItem: Item.toNotch(null) });
    c.on("block_place", p => {
      const found = chests[`${p.location.x},${p.location.y},${p.location.z}`]; if (!found) return;
      open = found; log.opened = (log.opened || 0) + 1;
      c.write("open_window", { windowId: 5, inventoryType: 2, windowTitle: { type: "string", value: "Chest" } }); sendChest();
    });
    c.on("close_window", () => { open = null; });
    c.on("window_click", p => {
      if (p.windowId === 5 && open) {
        const fromChest = p.slot < 27, list = fromChest ? open : slots, at = fromChest ? p.slot : p.slot - 27 + 9, item = list[at];
        if (p.mode === 1 && item) {
          const to = fromChest ? slots : open, free = to.findIndex((i, k) => !i && (!fromChest || (k >= 9 && k < 45)));
          if (free >= 0) { to[free] = item; list[at] = null; }
        }
        return sendChest();
      }
      if (p.mode === 4 && slots[p.slot]) { log.tossed += slots[p.slot].count; slots[p.slot] = null; }
      if (p.mode === 2) { const h = 36 + p.mouseButton, t = slots[h]; slots[h] = slots[p.slot]; slots[p.slot] = t; }
      sendSlots();
    });
    const said = m => { log.chat.push(m); if (m === "/home" && home) teleport(home); if (m === "/rtp" && rtp) teleport(typeof rtp === "function" ? rtp() : rtp); };
    c.on("chat_command", p => said("/" + p.command)); c.on("chat_command_signed", p => said("/" + p.command)); c.on("chat_message", p => said(p.message));
  });
  const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: "tester", version: VERSION, hideErrors: false });
  bot.loadPlugin(pathfinder);
  await new Promise((ok, no) => { bot.once("spawn", ok); bot.once("error", no); bot.once("kicked", r => no(new Error(JSON.stringify(r)))); });
  await bot.waitForChunksToLoad?.();
  return { bot, server, registry, Item, log, set: change, get, drop, slots, sendSlots, goals, Movements, teleport,
    health: h => client.write("update_health", { health: h, food: 20, foodSaturation: 5 }), confirmDigs: on => { silent = !on; },
    close() { clearInterval(settle); try { bot.quit(); } catch {} server.close(); } };
}
module.exports = { createWorld, VERSION };
