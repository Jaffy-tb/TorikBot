// A small Minecraft server for tests: one flat (or empty) world, any number of real bots. Blocks
// come out the way the game makes them (from the clicked face, the spot on it, and where the
// player looks), and it refuses what the game refuses.
const net = require("node:net");
const mc = require("minecraft-protocol");
const mineflayer = require("mineflayer");
const { pathfinder, goals } = require("mineflayer-pathfinder");
const { Vec3 } = require("vec3");
const { facts, DIRS, OPP, CW, CCW, itemFor } = require("../../src/blocks");
const VERSION = process.env.TEST_VERSION || "26.1";
const NAMES = ["down", "up", "north", "south", "west", "east"];
const key = (x, y, z) => `${x},${y},${z}`;

async function createWorld({ ground = 64, size = 5, build = () => {}, strictFaces = false } = {}) {
  const registry = require("prismarine-registry")(VERSION), Chunk = require("prismarine-chunk")(registry), Item = require("prismarine-item")(registry), f = facts(registry);
  const chunks = new Map(), players = new Map(), log = { placed: 0, refused: 0, broken: [], why: {}, chat: [] };
  const col = (x, z) => chunks.get(`${x >> 4},${z >> 4}`), v = new Vec3(0, 0, 0);
  const sidAt = (x, y, z) => { const c = col(x, z); if (!c) return 0; v.x = x & 15; v.y = y; v.z = z & 15; return c.getBlockStateId(v); };
  const at = (x, y, z) => col(x, z) ? f.describe(sidAt(x, y, z)) : null;
  const all = (n, d) => { for (const p of players.values()) p.c.write(n, d); };
  const setSid = (x, y, z, sid) => { const c = col(x, z); if (!c) return; v.x = x & 15; v.y = y; v.z = z & 15; c.setBlockStateId(v, sid); all("block_change", { location: { x, y, z }, type: sid }); };
  const set = (x, y, z, name, props = {}) => setSid(x, y, z, f.stateId(name, props));
  for (let cx = -size; cx <= size; cx++) for (let cz = -size; cz <= size; cz++) {
    const c = new Chunk({ minY: -64, worldHeight: 384 }), p = new Vec3(0, 0, 0);
    if (ground !== null) for (p.x = 0; p.x < 16; p.x++) for (p.z = 0; p.z < 16; p.z++) for (p.y = 40; p.y <= ground; p.y++) c.setBlockStateId(p, f.stateId(p.y === 40 ? "bedrock" : p.y === ground ? "grass_block" : "stone"));
    chunks.set(`${cx},${cz}`, c);
  }
  build({ set, at });
  const port = await new Promise(done => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version: VERSION, port, host: "127.0.0.1", validateChannelProtocol: false, maxPlayers: 20 });
  let nextId = 1; const spawns = new Map();
  const no = (why, p) => { log.refused++; log.why[why] = (log.why[why] || 0) + 1; return false; };

  // ---- The game's placement rules, written from how the game behaves (not from the plugin's own rules)
  const flat = yaw => ["south", "west", "north", "east"][((Math.round(yaw / 90) % 4) + 4) % 4];
  function near(p) { // the six directions, the one the player looks along most first
    const a = p.pitch * Math.PI / 180, b = -p.yaw * Math.PI / 180, x = Math.sin(b) * Math.cos(a), y = -Math.sin(a), z = Math.cos(b) * Math.cos(a);
    return Object.entries(DIRS).map(([n, d]) => [n, d[0] * x + d[1] * y + d[2] * z]).sort((q, r) => r[1] - q[1]).map(q => q[0]);
  }
  const solidBody = (d, x, y, z) => { if (!d.boxes.length) return false; for (const p of players.values()) { const q = p.pos; if (d.boxes.some(b => q.x - 0.299 < x + b[3] && q.x + 0.299 > x + b[0] && q.y < y + b[4] - 1e-4 && q.y + 1.799 > y + b[1] && q.z - 0.299 < z + b[5] && q.z + 0.299 > z + b[2])) return true; } return false; };
  const sturdy = (x, y, z, face) => !!at(x, y, z)?.sturdy[face], post = (x, y, z) => { const d = at(x, y, z); return !!d && (d.sturdy.up || d.post); };
  function stateFor(name, p, face, cur, t, replaced) {   // like the game: the clicked side counts first, then where the player looks
    const look = flat(p.yaw), base = f.of(name) , has = k => base && k in base.props, view6 = near(p), n6 = replaced ? view6 : [OPP[face], ...view6.filter(d => d !== OPP[face])], [x, y, z] = t, [nx, ny, nz] = DIRS[face], behind = [x - nx, y - ny, z - nz];
    const upper = face === "down" || (face !== "up" && cur.y > 0.5);
    if (/_slab$/.test(name)) return { type: upper ? "top" : "bottom" };
    if (/_stairs$/.test(name)) return { facing: look, half: upper ? "top" : "bottom" };
    if (/_trapdoor$/.test(name)) return ny ? { facing: OPP[look], half: face === "up" ? "bottom" : "top" } : { facing: face, half: cur.y > 0.5 ? "top" : "bottom" };
    if (/_log$|_wood$|_stem$|_hyphae$|^(hay_block|basalt|polished_basalt|bone_block|quartz_pillar|deepslate|chain|iron_chain)$/.test(name)) return { axis: nx ? "x" : ny ? "y" : "z" };
    if (/torch$|_sign$|_banner$/.test(name) && !/hanging/.test(name)) {
      const wall = name.replace(/_?(torch|sign|banner)$/, (_, q) => `${_[0] === "_" ? "_" : ""}wall_${q}`);
      for (const d of n6) { if (d === "up") continue; if (d === "down") { if (post(x, y - 1, z)) return {}; } else { const [a, , b] = DIRS[d]; if (sturdy(x + a, y, z + b, OPP[d])) return { name: wall, facing: OPP[d] }; } } return null;
    }
    if (name === "ladder") { if (!ny && sturdy(...behind, face)) return { facing: face }; for (const d of n6) if (!/up|down/.test(d)) { const [a, , b] = DIRS[d]; if (sturdy(x + a, y, z + b, OPP[d])) return { facing: OPP[d] }; } return null; }
    if (/lantern$/.test(name) && !/^(jack|sea)/.test(name)) { for (const d of n6) { if (d === "up" && post(x, y + 1, z)) return { hanging: "true" }; if (d === "down" && post(x, y - 1, z)) return { hanging: "false" }; } return null; }
    if (/_button$|^(lever|grindstone)$/.test(name)) { for (const d of n6) { const [a, b, c] = DIRS[d]; if (name !== "grindstone" && !sturdy(x + a, y + b, z + c, OPP[d])) continue; return d === "down" ? { face: "floor", facing: look } : d === "up" ? { face: "ceiling", facing: look } : { face: "wall", facing: OPP[d] }; } return null; }
    if (name === "hopper") return { facing: OPP[face] === "up" ? "down" : OPP[face] };
    if (name === "observer") return { facing: view6[0] };
    if (/piston$|^(dispenser|dropper|barrel)$/.test(name)) return { facing: OPP[view6[0]] };
    if (/_rod$|shulker_box$/.test(name)) return { facing: face };
    if (/^(trapped_)?chest$/.test(name)) {
      let facing = OPP[look], type = "single"; const other = (a, b, c) => { const d = at(a, b, c); return d?.name === name && d.props.type === "single" ? d.props.facing : null; };
      if (p.sneak) { if (!ny) { const o = other(...behind); if (o && (DIRS[o][0] !== 0) !== (nx !== 0)) { facing = o; type = CCW[o] === OPP[face] ? "right" : "left"; } } }
      else for (const [s, ty] of [[CW, "left"], [CCW, "right"]]) { const [a, , b] = DIRS[s[facing]]; if (type === "single" && other(x + a, y, z + b) === facing) type = ty; }
      return { facing, type };
    }
    if (/anvil$/.test(name)) return { facing: CW[look] };
    if (/_door$/.test(name)) { if (!sturdy(x, y - 1, z, "up") || !at(x, y + 1, z)?.replaceable) return null; return { facing: look, half: "lower" }; }
    if (/_bed$/.test(name)) { const [a, , b] = DIRS[look]; if (!at(x + a, y, z + b)?.replaceable) return null; return { facing: look, part: "foot" }; }
    if (/_fence_gate$|campfire$/.test(name)) return { facing: look };
    if (name === "cocoa") return { facing: OPP[face] };
    if (/^(wheat|carrots|potatoes|beetroots|pumpkin_stem|melon_stem)$/.test(name)) return at(x, y - 1, z)?.name === "farmland" ? {} : null;
    if (name === "nether_wart") return at(x, y - 1, z)?.name === "soul_sand" ? {} : null;
    if (name === "sugar_cane") return /^(sugar_cane|sand|dirt|grass_block|red_sand)$/.test(at(x, y - 1, z)?.name) ? {} : null;
    if (name === "cactus") return /^(sand|red_sand|cactus)$/.test(at(x, y - 1, z)?.name) && ["north", "south", "east", "west"].every(d => at(x + DIRS[d][0], y, z + DIRS[d][2]).empty) ? {} : null;
    if (/rail$|_carpet$|_pressure_plate$|^(redstone_wire|repeater|comparator)$/.test(name)) { if (!/_carpet$/.test(name) && !sturdy(x, y - 1, z, "up")) return null; return has("facing") ? { facing: OPP[look] } : /rail$/.test(name) ? { shape: /north|south/.test(look) ? "north_south" : "east_west" } : {}; }
    if (has("facing")) return { facing: OPP[look] };
    return {};
  }
  function afterChange(x, y, z) { // the halves of double chests follow each other
    for (const [dx, , dz] of [DIRS.north, DIRS.south, DIRS.west, DIRS.east]) {
      const d = at(x, y, z), o = at(x + dx, y, z + dz); if (!o || !/^(trapped_)?chest$/.test(o.name)) continue;
      const side = Object.keys(DIRS).find(k => DIRS[k][0] === dx && DIRS[k][2] === dz && !DIRS[k][1]);
      if (d.name === o.name && d.props.facing === o.props.facing && d.props.type !== "single" && (d.props.type === "left" ? CW : CCW)[d.props.facing] === side && o.props.type === "single") set(x + dx, y, z + dz, o.name, { ...o.props, type: d.props.type === "left" ? "right" : "left" });
      if (d.name !== o.name && o.props.type !== "single" && (o.props.type === "left" ? CW : CCW)[o.props.facing] === OPP[side]) set(x + dx, y, z + dz, o.name, { ...o.props, type: "single" });
    }
  }
  const eyeOf = p => new Vec3(p.pos.x, p.pos.y + (p.sneak ? 1.27 : 1.62), p.pos.z);
  function place(p, packet) {
    const loc = packet.location, face = NAMES[packet.direction], cur = { x: packet.cursorX, y: packet.cursorY, z: packet.cursorZ }, clicked = at(loc.x, loc.y, loc.z), item = p.slots[36 + p.held];
    if (!clicked) return no("not loaded");
    const eye = eyeOf(p), far = Math.hypot(eye.x - loc.x - cur.x, eye.y - loc.y - cur.y, eye.z - loc.z - cur.z); if (far > 5.5) return no("too far");
    const [nx, ny, nz] = DIRS[face];
    if (strictFaces && (eye.x - loc.x - cur.x) * nx + (eye.y - loc.y - cur.y) * ny + (eye.z - loc.z - cur.z) * nz <= 0) return no("face not in sight");
    if (!p.sneak || !item) {
      const q = clicked.props;
      if (clicked.name === "repeater") return set(loc.x, loc.y, loc.z, "repeater", { ...q, delay: String(Number(q.delay) % 4 + 1) }), true;
      if (clicked.name === "comparator") return set(loc.x, loc.y, loc.z, "comparator", { ...q, mode: q.mode === "compare" ? "subtract" : "compare" }), true;
      if (/_trapdoor$|_fence_gate$/.test(clicked.name) && !/^iron/.test(clicked.name)) return set(loc.x, loc.y, loc.z, clicked.name, { ...q, open: q.open === "true" ? "false" : "true" }), true;
      if (world.hooks?.open(p, clicked, [loc.x, loc.y, loc.z])) return true;
      if (clicked.interactive && !/hopper_|candle|redstone_wire|flower_pot/.test(clicked.name) && !clicked.replaceable) return no(`opened ${clicked.name}`);
    }
    if (!item) return no("empty hand");
    if (/_hoe$/.test(item.name) && /^(dirt|grass_block)$/.test(clicked.name) && face !== "down" && at(loc.x, loc.y + 1, loc.z).air) return set(loc.x, loc.y, loc.z, "farmland"), true;
    if (/bucket$/.test(item.name)) return false;
    let block = [...(registry.blocksArray)].find(b => itemFor(b.name, registry) === item.name && !/wall_|attached|farmland|dirt_path|_plant$|double/.test(b.name) && b.name !== "tall_seagrass")?.name; if (registry.blocksByName[item.name] && item.name !== "string") block = item.name;
    if (!block) return no(`${item.name} isn't a block`);
    let t = [loc.x + nx, loc.y + ny, loc.z + nz];
    if (/_slab$/.test(block) && clicked.name === block && clicked.props.type !== "double" && ((clicked.props.type === "bottom" && face === "up") || (clicked.props.type === "top" && face === "down"))) { set(loc.x, loc.y, loc.z, block, { type: "double" }); return used(p); }
    if (/candle$/.test(block) && clicked.name === block && clicked.props.candles < 4) { set(loc.x, loc.y, loc.z, block, { candles: String(Number(clicked.props.candles) + 1) }); return used(p); }
    if (clicked.replaceable && !clicked.fluid) t = [loc.x, loc.y, loc.z];
    const there = at(...t); if (!there) return no("not loaded");
    if (/_slab$/.test(block) && there.name === block && there.props.type !== "double") { if (solidBody(f.of(block, { type: "double" }), ...t)) return no("somebody stands there"); set(...t, block, { type: "double" }); return used(p); }
    if (!there.replaceable) return no(`${there.name} is there`);
    const s = stateFor(block, p, face, cur, t, t[0] === loc.x && t[1] === loc.y && t[2] === loc.z); if (!s) return no(`no support for ${block}`);
    const { name = block, ...props } = s; if (there.name === "water" && "waterlogged" in f.of(name).props) props.waterlogged = "true";
    if (solidBody(f.of(name, props), ...t)) return no("somebody stands there");
    set(...t, name, props);
    if (/_door$/.test(name)) set(t[0], t[1] + 1, t[2], name, { ...props, half: "upper" });
    if (/_bed$/.test(name)) set(t[0] + DIRS[props.facing][0], t[1], t[2] + DIRS[props.facing][2], name, { ...props, part: "head" });
    if (/chest$/.test(name)) afterChange(...t);
    return used(p);
  }
  function used(p) { log.placed++; const s = 36 + p.held, i = p.slots[s]; p.slots[s] = i.count > 1 ? new Item(i.type, i.count - 1) : null; send(p, s); return true; }
  function pour(p) { // buckets: the server looks along the player's own view
    const item = p.slots[36 + p.held]; if (!/^(water|lava)_bucket$|^bucket$/.test(item?.name || "")) return;
    const a = p.pitch * Math.PI / 180, b = p.yaw * Math.PI / 180, d = new Vec3(-Math.sin(b) * Math.cos(a), -Math.sin(a), Math.cos(b) * Math.cos(a)), eye = eyeOf(p); let last = null;
    for (let s = 0; s < 5; s += 0.01) {
      const q = eye.plus(d.scaled(s)), c = [Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)], w = at(...c);
      if (w && w.boxes.some(k => q.x - c[0] >= k[0] && q.x - c[0] <= k[3] && q.y - c[1] >= k[1] && q.y - c[1] <= k[4] && q.z - c[2] >= k[2] && q.z - c[2] <= k[5])) { if (item.name === "bucket" || !last || !at(...last).replaceable) return no("bucket: no room"); set(...last, item.name.replace("_bucket", "")); p.slots[36 + p.held] = new Item(registry.itemsByName.bucket.id, 1); send(p, 36 + p.held); log.placed++; return true; }
      if (item.name === "bucket" && w?.fluid) { p.slots[36 + p.held] = new Item(registry.itemsByName[`${w.name}_bucket`].id, 1); set(...c, "air"); send(p, 36 + p.held); return true; }
      last = c;
    }
    return no("bucket: nothing in reach");
  }
  const send = (p, s) => p.c.write("set_slot", { windowId: 0, stateId: 1, slot: s, item: Item.toNotch(p.slots[s]) });
  const sendAll = p => p.c.write("window_items", { windowId: 0, stateId: 1, items: p.slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(null) });
  function give(name, item, count) { const p = players.get(name), type = registry.itemsByName[item]; let left = count; const max = type.stackSize;
    for (let s = 9; s < 45 && left > 0; s++) { const i = p.slots[s]; if (i && (i.name !== item || i.count >= max)) continue; const n = Math.min(left, max - (i?.count || 0)); p.slots[s] = new Item(type.id, (i?.count || 0) + n); left -= n; } sendAll(p); return count - left; }
  function take(name, item, count) { const p = players.get(name); let left = count; for (let s = 9; s < 45 && left > 0; s++) { const i = p.slots[s]; if (i?.name !== item) continue; const n = Math.min(left, i.count); p.slots[s] = i.count > n ? new Item(i.type, i.count - n) : null; left -= n; } sendAll(p); return count - left; }
  let tp = 1; const teleport = (name, q) => { const p = players.get(name); p.pos = q.clone(); p.top = q.y; p.c.write("position", { teleportId: tp++, x: q.x, y: q.y, z: q.z, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} }); };
  // Over to another world. The blocks are the same in all of them; what matters is that the bot is told.
  const WORLDS = ["overworld", "overworld_caves", "the_end", "the_nether"];
  const warp = (name, q, world) => {
    const p = players.get(name); if (p.world !== world) {
      p.world = world; p.c.write("respawn", { worldState: { ...registry.loginPacket.worldState, dimension: WORLDS.indexOf(world), name: `minecraft:${world}` }, copyMetadata: 3 }); sendChunks(p.c, world !== "overworld");
      p.c.write("update_health", { health: 20, food: 20, foodSaturation: 5 }); sendAll(p);
    } teleport(name, q);
  };
  // The End and the Nether are 256 high and start at 0, so the same blocks go into other chunks there.
  const low = from => { const c = new Chunk({ minY: 0, worldHeight: 256 }), q = new Vec3(0, 0, 0); for (q.y = 40; q.y < 90; q.y++) for (q.x = 0; q.x < 16; q.x++) for (q.z = 0; q.z < 16; q.z++) { const s = from.getBlockStateId(q); if (s) c.setBlockStateId(q, s); } return c; };
  const sendChunks = (c, other = false) => { for (const [k, was] of chunks) { const chunk = other ? low(was) : was; const [x, z] = k.split(",").map(Number); c.write("map_chunk", { x, z, groundUp: true, heightmaps: registry.version[">="]("1.21.5") ? [] : { type: "compound", name: "", value: {} }, chunkData: chunk.dump(), blockEntities: [], ...chunk.dumpLight() }); } };
  const tell = (name, text) => players.get(name)?.c.write("system_chat", { content: { type: "string", value: text }, isActionBar: false });
  // An animal that stands there, dies on the third hit, and what it leaves goes to whoever hit it.
  const beasts = new Map(), spawnMob = (name, kind, q, drop, many = 2) => { const id = nextId++; beasts.set(id, { id, kind, q, drop, many, hp: 3 }); players.get(name).c.write("spawn_entity", { entityId: id, objectUUID: "00000000-0000-4000-8000-" + String(id).padStart(12, "0"), type: registry.entitiesByName[kind].id, x: q.x, y: q.y, z: q.z, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, headPitch: 0, objectData: 0 }); };
  const hit = (p, id) => { const b = beasts.get(id); if (!b) return; if (p.pos.distanceTo(b.q) > 4.5) return no("hit from too far"); if (--b.hp) return; beasts.delete(id); p.c.write("entity_destroy", { entityIds: [id] }); give(p.name, b.drop, b.many); };
  // With world.loot set, what is dug drops as an item and whoever dug it picks it up, like in the game.
  const dropFor = (p, name, x, y, z) => {
    const id = nextId++, one = Item.toNotch(new Item(registry.itemsByName[name].id, 1));
    p.c.write("spawn_entity", { entityId: id, objectUUID: "00000000-0000-4000-8000-" + String(id).padStart(12, "0"), type: registry.entitiesByName.item.id, x: x + 0.5, y: y + 0.1, z: z + 0.5, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, headPitch: 0, objectData: 0 }); p.c.write("entity_metadata", { entityId: id, metadata: [{ key: 8, type: "item_stack", value: one }] });
    setTimeout(() => { if (!players.has(p.name)) return; p.c.write("collect", { collectedEntityId: id, collectorEntityId: p.id, pickupItemCount: 1 }); give(p.name, name, 1); p.c.write("entity_destroy", { entityIds: [id] }); }, 150);
  };
  let onChat = () => {};
  server.on("playerJoin", c => {
    const id = nextId++, p = { c, id, name: c.username, slots: Array(46).fill(null), held: 0, pos: (spawns.get(c.username) || new Vec3(8.5, 65, 8.5)).clone(), yaw: 0, pitch: 0, sneak: false, world: "overworld", top: (spawns.get(c.username) || { y: 65 }).y };
    c.write("login", { ...registry.loginPacket, entityId: id });
    sendChunks(c);
    players.set(c.username, p); c.write("update_health", { health: 20, food: 20, foodSaturation: 5 }); teleport(c.username, p.pos); sendAll(p);
    const moved = q => { p.pos = new Vec3(q.x, q.y, q.z); if (q.y < -70) { log.fell = (log.fell || 0) + 1; teleport(c.username, spawns.get(c.username) || new Vec3(8.5, 65, 8.5)); } }, turned = q => { p.yaw = q.yaw; p.pitch = q.pitch; };
    c.on("position", moved); c.on("position_look", q => { moved(q); turned(q); }); c.on("look", turned); 
    // The change of hand and the question for statistics are handled in order, but not while the server stands still.
    const inOrder = fn => world.stalled > Date.now() ? setTimeout(() => inOrder(fn), world.stalled - Date.now()) : fn();
    c.on("held_item_slot", q => inOrder(() => { p.held = q.slotId; })); c.on("client_command", q => { if (q.actionId === 1 || q.actionId === "request_stats" || q.payload === 1) inOrder(() => c.write("statistics", { entries: [] })); });
    c.on("player_input", q => { p.sneak = !!(q.inputs?.shift ?? q.inputs?.sneak); }); c.on("entity_action", q => { if (/sneak/.test(q.actionId)) p.sneak = q.actionId === "start_sneaking"; if (q.actionId === 0) p.sneak = true; if (q.actionId === 1) p.sneak = false; });
    // As in the game: with one half of a bed or door the other half goes too.
    const other = (x, y, z, d) => {
      const f = DIRS[d.props.facing], s = d.props.part === "head" ? -1 : 1, o = /_bed$/.test(d.name) ? [x + f[0] * s, y, z + f[2] * s] : /_door$/.test(d.name) ? [x, y + (d.props.half === "upper" ? -1 : 1), z] : null;
      if (o && at(...o)?.name === d.name) setSid(...o, 0);
    };
    c.on("block_dig", q => {
      const { x, y, z } = q.location, d = at(x, y, z); if (q.status > 2) return; const instant = q.status === 0 && d?.hardness === 0;
      if ((q.status === 2 || instant) && d && !d.air && !d.fluid) { if (Math.hypot(eyeOf(p).x - x - 0.5, eyeOf(p).y - y - 0.5, eyeOf(p).z - z - 0.5) > 6) no("dig too far"); else { log.broken.push(d.name); setSid(x, y, z, 0); other(x, y, z, d); world.hooks?.dug(p, d.name, [x, y, z]); if (/chest$/.test(d.name)) afterChange(x, y, z); const it = world.loot ? world.loot(d.name) : itemFor(d.name, registry); if (it && world.loot) dropFor(p, it, x, y, z); else if (it && (world.loot || /cobble|dirt|_slab|glass/.test(it)) && give(c.username, it, 1)) {} } }
      c.write("acknowledge_player_digging", { sequenceId: q.sequence });
    });
    c.on("block_place", q => { const { x, y, z } = q.location, n = DIRS[NAMES[q.direction]]; place(p, q); for (const [a, b, d] of [[x, y, z], [x + n[0], y + n[1], z + n[2]]]) if (col(a, d)) c.write("block_change", { location: { x: a, y: b, z: d }, type: sidAt(a, b, d) }); sendAll(p); c.write("acknowledge_player_digging", { sequenceId: q.sequence }); });
    c.on("attack", q => hit(p, q.entityId)); c.on("use_entity", q => { if (q.mouse === 1) hit(p, q.target); });
    c.on("use_item", q => { pour(p); c.write("acknowledge_player_digging", { sequenceId: q.sequence }); });
    c.on("close_window", () => world.hooks?.close(p));
    c.on("window_click", q => { if (world.hooks) return world.hooks.click(p, q); if (q.mode === 2) { const h = 36 + q.mouseButton, t = p.slots[h]; p.slots[h] = p.slots[q.slot]; p.slots[q.slot] = t; } else if (q.mode === 0 && q.slot >= 0) { const t = p.slots[q.slot]; p.slots[q.slot] = p.cursor || null; p.cursor = t; } sendAll(p); });
    const said = m => { log.chat.push([c.username, m]); if (!world.before?.(c.username, m)) onChat(c.username, m); }; c.on("chat_command", q => said("/" + q.command)); c.on("chat_command_signed", q => said("/" + q.command)); c.on("chat_message", q => said(q.message));
    c.on("end", () => players.delete(c.username));
  });
  const bots = [];
  async function join(name, pos, early = null) {
    spawns.set(name, pos); const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: name, version: VERSION, hideErrors: false }); bot.loadPlugin(pathfinder); if (process.env.CORE_WALKING) require("../../../../core/src/bot/walking").install(bot); bots.push(bot); early?.(bot);   // before the bot is in the world

    await new Promise((ok, bad) => { bot.once("spawn", ok); bot.once("error", bad); bot.once("kicked", r => bad(new Error(JSON.stringify(r)))); }); await bot.waitForChunksToLoad?.(); return bot;
  }
  // Players see each other (their places only).
  const world = { registry, facts: f, at, set, give, take, spawnMob, teleport, warp, tell, join, players, log, goals, key, onChat: fn => { onChat = fn; }, close() { for (const b of bots) try { b.quit(); } catch {} setTimeout(() => server.close(), 100); } };
  return world;
}
module.exports = { createWorld, VERSION };
