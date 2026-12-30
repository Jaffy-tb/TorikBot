// A tiny Minecraft server for tests: a flat piece of world, one real bot connected to it, and
// the real pathfinder. It answers digs like a server does (acknowledgement and block change),
// drops items, lets the bot pick them up, and understands /home and /rtp.
const net = require("node:net");
const mc = require("minecraft-protocol");
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const { Vec3 } = require("vec3");

const VERSION = process.env.TEST_VERSION || "1.21.4";
async function createWorld({ build = () => {}, spawn = new Vec3(8, 65, 8), size = 3, items = [], silentDigs = false, chests = {}, home = null, rtp = null, yields = () => 1, fallDamage = false, physics = false, walking = true, warmup = 0, leeway = 1.5 } = {}) {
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
  // Gives a whole chunk column one biome. The bot knows biomes by the list in the login packet, and
  // the one in the test data has no pale_garden.
  const biomeId = name => Object.values(registry.biomes).map(b => b.name).filter(n => n !== "pale_garden").indexOf(name);
  const biome = (cx, cz, name) => { const c = chunks.get(`${cx},${cz}`), at = new Vec3(0, 0, 0); if (c) for (at.y = -64; at.y < 320; at.y += 4) for (at.x = 0; at.x < 16; at.x += 4) for (at.z = 0; at.z < 16; at.z += 4) c.setBiome(at, biomeId(name)); };
  build({ set, get, biome, fill: (a, b, n) => { for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) set(x, y, z, n); } });

  const port = await new Promise(done => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version: VERSION, port, host: "127.0.0.1", validateChannelProtocol: false });
  const log = { chat: [], broken: [], tossed: 0, throws: 0, back: 0, falls: [], health: 20, pos: spawn.clone(), yaw: 0, pitch: 0 };
  let client = null, entity = 100, silent = silentDigs;
  const drops = new Map(), slots = Array(46).fill(null);
  items.forEach(([slot, name, count = 1]) => { slots[slot] = new Item(registry.itemsByName[name].id, count); });
  let hidden = false, cursor = null;               // what hangs on the mouse pointer
  const sendSlots = () => client.write("window_items", { windowId: 0, stateId: 1, items: slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(hidden ? null : cursor) });
  let tp = 1;
  const teleport = p => { log.pos = p.clone(); log.peak = p.y; client.write("position", { teleportId: tp++, x: p.x + 0.5, y: p.y, z: p.z + 0.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} }); };
  function change(x, y, z, name) { set(x, y, z, name); client.write("block_change", { location: { x, y, z }, type: id(name) }); if (physics) stir(x, y, z); }
  // With `physics`: loose blocks fall and water runs into gaps, both a moment after something next to them changed.
  const LOOSE = /^(sand|red_sand|gravel)$/, AROUND = [[0, 0, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]], gives = n => /^(air|cave_air|water)$/.test(n || "");
  const later = [], flying = new Set(); let ticks = 0;
  function stir(x, y, z) { for (const [a, b, c] of AROUND) { later.push({ at: ticks + 2, sand: true, x: x + a, y: y + b, z: z + c }); later.push({ at: ticks + 5, x: x + a, y: y + b, z: z + c }); } }
  function tick() {
    ticks++;
    for (const u of later.splice(0)) {
      if (u.at > ticks) { later.push(u); continue; }
      const { x, y, z } = u, name = get(x, y, z);
      if (u.sand && LOOSE.test(name) && gives(get(x, y - 1, z))) {
        const e = { id: ++entity, name, x, y, z, v: 0 }; flying.add(e);
        client.write("spawn_entity", { entityId: e.id, objectUUID: "00000000-0000-4000-8000-" + String(e.id).padStart(12, "0"), type: registry.entitiesByName.falling_block.id, x: x + 0.5, y, z: z + 0.5, pitch: 0, yaw: 0, headPitch: 0, objectData: id(name), velocityX: 0, velocityY: 0, velocityZ: 0, velocity: { x: 0, y: 0, z: 0 } });
        change(x, y, z, "air");
      } else if (!u.sand && name === "air" && AROUND.slice(1).some(([a, b, c]) => get(x + a, y + b, z + c) === "water")) change(x, y, z, "water");
    }
    for (const e of flying) {
      e.v = (e.v + 0.04) * 0.98; e.y -= e.v;
      const low = Math.floor(e.y); if (gives(get(e.x, low, e.z))) continue;
      flying.delete(e); client.write("entity_destroy", { entityIds: [e.id] });
      if (gives(get(e.x, low + 1, e.z))) change(e.x, low + 1, e.z, e.name); else drop(e.x, low + 1, e.z, e.name);
    }
    // What the bot's head is in: a solid block smothers it, water uses up its air.
    const eye = log.pos.offset(0, 1.62, 0), hurt = (n, why) => { if (log.health <= 0) return; log[why] = (log[why] || 0) + n; log.health = Math.max(0, log.health - n); if (!log.health) log.diedOf = why; client.write("update_health", { health: log.health, food: 20, foodSaturation: 5 }); };
    const shut = [-0.24, 0.24].some(x => [-0.24, 0.24].some(z => registry.blocksByName[get(Math.floor(eye.x + x), Math.floor(eye.y), Math.floor(eye.z + z))]?.boundingBox === "block"));
    if (shut && ticks % 10 === 0) hurt(1, "smothered");
    const before = log.air; log.air = get(Math.floor(eye.x), Math.floor(eye.y), Math.floor(eye.z)) === "water" ? log.air - 1 : Math.min(300, log.air + 4);
    if (log.air <= -20) { log.air = 0; hurt(2, "drowned"); }
    if (Math.round(before / 15) !== Math.round(log.air / 15)) client.write("entity_metadata", { entityId: 1, metadata: [{ key: 1, type: "int", value: log.air }] });
  }
  log.air = 300;
  const clock = physics ? setInterval(() => { if (client && log.ready) tick(); }, 50) : null;
  function drop(x, y, z, name, count = 1) {
    const e = { id: ++entity, name, count, x: x + 0.5, y: y + 0.1, z: z + 0.5, at: Date.now() }; drops.set(e.id, e);
    client.write("spawn_entity", { entityId: e.id, objectUUID: "00000000-0000-4000-8000-" + String(e.id).padStart(12, "0"), type: registry.entitiesByName.item.id, x: e.x, y: e.y, z: e.z, pitch: 0, yaw: 0, headPitch: 0, objectData: 0, velocityX: 0, velocityY: 0, velocityZ: 0, velocity: { x: 0, y: 0, z: 0 } });
    client.write("entity_metadata", { entityId: e.id, metadata: [{ key: 8, type: "item_stack", value: Item.toNotch(new Item(registry.itemsByName[name].id, count)) }] });
  }
  // A thrown stack flies like in the game: from just under the eyes, slowed by the air, stopped by
  // walls, sliding a little on the ground. It can be picked up again after two seconds.
  function toss(item) {
    const p = log.pos.offset(0, 1.32, 0), a = log.yaw * Math.PI / 180, b = log.pitch * Math.PI / 180;
    const v = new Vec3(-Math.sin(a) * Math.cos(b) * 0.3, 0.1 - Math.sin(b) * 0.3, Math.cos(a) * Math.cos(b) * 0.3);
    const shut = q => [-0.125, 0.125].some(x => [-0.125, 0.125].some(z => [0, 0.24].some(y => { const n = get(Math.floor(q.x + x), Math.floor(q.y + y), Math.floor(q.z + z)); return !n || registry.blocksByName[n].boundingBox !== "empty"; })));
    for (let t = 0; t < 60; t++) {
      v.y -= 0.04; let ground = false;
      for (const k of ["y", "x", "z"]) { const q = p.clone(); q[k] += v[k]; if (shut(q)) { if (k === "y" && v.y < 0) ground = true; v[k] = 0; } else p[k] = q[k]; }
      const drag = ground ? 0.588 : 0.98; v.x *= drag; v.z *= drag; v.y *= 0.98;
      if (ground && Math.hypot(v.x, v.z) < 0.003) break;
    }
    log.tossed += item.count; log.throws++;
    drop(p.x - 0.5, p.y - 0.1, p.z - 0.5, item.name, item.count);
    Object.assign(drops.get(entity), { at: Date.now() + 1500, thrown: true });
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
      if (e.thrown) log.back += e.count;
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
    teleport(spawn); sendSlots(); log.ready = true;
    // How far each fall was, and what it costs: a heart half for every block beyond three.
    const moved = p => {
      const wet = /water/.test(get(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) || "");
      log.pos = new Vec3(p.x, p.y, p.z); log.peak = wet ? p.y : Math.max(log.peak ?? p.y, p.y);
      if (!(p.onGround ?? p.flags?.onGround)) return;
      const fell = Math.round((log.peak - p.y) * 10) / 10; log.peak = p.y;
      if (fell > 1.3) log.falls.push(fell);
      const hurt = Math.ceil(fell - 3); if (!fallDamage || hurt <= 0 || log.health <= 0) return;
      log.health = Math.max(0, log.health - hurt); client.write("update_health", { health: log.health, food: 20, foodSaturation: 5 });
    };
    c.on("position", moved); c.on("position_look", moved);
    const turned = p => { log.yaw = p.yaw; log.pitch = p.pitch; }; c.on("look", turned); c.on("position_look", turned);
    c.on("block_dig", p => {
      const { x, y, z } = p.location, name = get(x, y, z);
      if (p.status === 3 || p.status === 4) return;
      if (silent) return;
      const instant = p.status === 0 && registry.blocksByName[name]?.hardness === 0;
      if ((p.status === 2 || instant) && name && name !== "air") {
        change(x, y, z, "air"); log.broken.push(name);
        const d = registry.blocksByName[name].drops?.[0]; if (d !== undefined) drop(x, y, z, registry.items[d].name, yields(name));
      }
      c.write("acknowledge_player_digging", { sequenceId: p.sequence });
    });
    // Chests: { "x,y,z": [27 slots] }. Opening, shift-clicks both ways, closing.
    let open = null;
    const sendChest = () => c.write("window_items", { windowId: 5, stateId: 1, items: [...open, ...slots.slice(9, 45)].map(i => Item.toNotch(i || null)), carriedItem: Item.toNotch(null) });
    // Blocks can be placed in open places the bot's own body doesn't fill.
    // The change of hand and the question for statistics are handled in order, but not while the server
    // stands still (stall); a command doesn't wait in that order.
    const inOrder = fn => log.stalled > Date.now() ? setTimeout(() => inOrder(fn), log.stalled - Date.now()) : fn();
    let held = 0; c.on("held_item_slot", p => inOrder(() => { held = log.held = p.slotId; }));
    c.on("client_command", p => { if (p.actionId === 1 || p.actionId === "request_stats" || p.payload === 1) inOrder(() => c.write("statistics", { entries: [] })); });
    const place = p => {
      const [dx, dy, dz] = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]][p.direction], x = p.location.x + dx, y = p.location.y + dy, z = p.location.z + dz;
      const slot = 36 + held, item = slots[slot], me = log.pos, name = get(x, y, z);
      const inside = Math.abs(me.x - x - 0.5) < 0.8 && Math.abs(me.z - z - 0.5) < 0.8 && me.y < y + 1 && me.y + 1.8 > y;
      const fine = item && registry.blocksByName[item.name] && name && registry.blocksByName[name].boundingBox === "empty" && !inside;
      // Placed or not, the server tells the block that was clicked first, then the one in front of it.
      const under = p.location; change(under.x, under.y, under.z, get(under.x, under.y, under.z));
      if (fine) { change(x, y, z, item.name); log.placed = (log.placed || 0) + 1; slots[slot] = item.count > 1 ? new Item(item.type, item.count - 1) : null; sendSlots(); }
      else if (name) { change(x, y, z, name); log.refused = (log.refused || 0) + 1; }
      c.write("acknowledge_player_digging", { sequenceId: p.sequence });
    };
    c.on("block_place", p => {
      const found = chests[`${p.location.x},${p.location.y},${p.location.z}`]; if (!found) return place(p);
      open = found; log.opened = (log.opened || 0) + 1;
      c.write("open_window", { windowId: 5, inventoryType: 2, windowTitle: { type: "string", value: "Chest" } }); sendChest();
    });
    c.on("close_window", () => { open = null; });
    c.on("close_window", p => {
      if (p.windowId !== 0 || !cursor) return;
      const free = slots.findIndex((i, k) => k >= 9 && k < 45 && !i), back = cursor; cursor = null; hidden = false;
      if (free >= 0) slots[free] = back; else toss(back);
      sendSlots();
    });
    c.on("window_click", p => {
      if (p.windowId === 5 && open) {
        const fromChest = p.slot < 27, list = fromChest ? open : slots, at = fromChest ? p.slot : p.slot - 27 + 9, item = list[at];
        if (p.mode === 1 && item) {
          const to = fromChest ? slots : open;
          for (const [k, i] of to.entries()) if (list[at] && i?.name === item.name && i.count < 64 && !i.nbt && item.stackSize > 1) { const all = i.count + list[at].count; to[k] = new Item(i.type, Math.min(64, all)); list[at] = all > 64 ? new Item(i.type, all - 64) : null; }
          if (!list[at]) return sendChest();
          const free = to.findIndex((i, k) => !i && (!fromChest || (k >= 9 && k < 45)));
          if (free >= 0) { to[free] = list[at]; list[at] = null; }
        }
        return sendChest();
      }
      if (p.mode === 0 && p.slot === -999 && cursor) { const gone = cursor; cursor = null; toss(gone); }
      if (p.mode === 4 && slots[p.slot] && !cursor) {   // ignored with something on the pointer, as the real server does
        const gone = slots[p.slot]; slots[p.slot] = null; toss(gone); }
      if (p.mode === 0 && p.mouseButton === 0 && p.slot >= 9) {
        const there = slots[p.slot], same = cursor && there && cursor.name === there.name, n = same ? Math.min(cursor.count, 64 - there.count) : 0;
        if (same) { slots[p.slot] = new Item(there.type, there.count + n); cursor = cursor.count > n ? new Item(cursor.type, cursor.count - n) : null; } else { slots[p.slot] = cursor; cursor = there; }
      }
      if (p.mode === 0 && p.mouseButton === 1 && p.slot >= 9) {   // right: one from the cursor, or half of the stack
        const there = slots[p.slot], less = (i, n) => i.count > n ? new Item(i.type, i.count - n) : null;
        if (!cursor && there) { const half = Math.ceil(there.count / 2); cursor = new Item(there.type, half); slots[p.slot] = less(there, half); }
        else if (cursor && (!there || (there.name === cursor.name && there.count < 64))) { slots[p.slot] = new Item(cursor.type, (there?.count || 0) + 1); cursor = less(cursor, 1); }
      }
      if (p.mode === 2) { const h = 36 + p.mouseButton, t = slots[h]; slots[h] = slots[p.slot]; slots[p.slot] = t; }
      sendSlots();
    });
    const said = m => { log.chat.push(m); if (m === "/home" && home) teleport(home); if (m === "/rtp" && rtp) { if (warmup) warming(rtp); else teleport(typeof rtp === "function" ? rtp() : rtp); } };
    // Many servers make a teleport wait and call it off when the player moves away meanwhile:
    // further than leeway, or (0) out of the block.
    const warming = to => {
      const from = log.pos.clone(), end = Date.now() + warmup;
      const iv = setInterval(() => {
        if (leeway ? log.pos.distanceTo(from) > leeway : !log.pos.floored().equals(from.floored())) { clearInterval(iv); log.calledOff = (log.calledOff || 0) + 1; client.write("system_chat", { content: { type: "string", value: "Teleport cancelled, you moved" }, isActionBar: false }); }
        else if (Date.now() > end) { clearInterval(iv); teleport(typeof to === "function" ? to() : to); }
      }, 50); iv.unref();
    };
    c.on("chat_command", p => said("/" + p.command)); c.on("chat_command_signed", p => said("/" + p.command)); c.on("chat_message", p => said(p.message));
  });
  const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: "tester", version: VERSION, hideErrors: false });
  bot.loadPlugin(pathfinder);
  // The walking core gives every bot (from rc.128 on).
  if (walking) try { require(require("node:path").join(process.env.TORIKBOT_CORE || require("node:path").resolve(__dirname, "../../../../core"), "src/bot/walking")).install(bot); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
  await new Promise((ok, no) => { bot.once("spawn", ok); bot.once("error", no); bot.once("kicked", r => no(new Error(JSON.stringify(r)))); });
  await bot.waitForChunksToLoad?.();
  return { onPointer(name, count, unseen = false) { cursor = new Item(registry.itemsByName[name].id, count); hidden = unseen; sendSlots(); }, sendSlots, stall: ms => { log.stalled = Date.now() + ms; }, bot, server, registry, Item, log, set: change, get, drop, slots, sendSlots, goals, Movements, teleport,
    fire: on => client.write("entity_metadata", { entityId: 1, metadata: [{ key: 0, type: "byte", value: on ? 1 : 0 }] }),
    health: (h, food = 20) => { log.health = h; client.write("update_health", { health: h, food, foodSaturation: food ? 5 : 0 }); }, confirmDigs: on => { silent = !on; },
    close() { clearInterval(settle); clearInterval(clock); try { bot.quit(); } catch {} server.close(); } };
}
module.exports = { createWorld, VERSION };
