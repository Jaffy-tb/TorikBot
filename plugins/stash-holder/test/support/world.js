// A tiny Minecraft server for the stash tests: flat land, chests (also double ones and barrels) with
// real window clicks, several bots at once that keep their place and bags between log-ins, players who
// only stand there, and teleport requests the way most servers word them.
const net = require("node:net");
const mc = require("minecraft-protocol");
const { Vec3 } = require("vec3");
const VERSION = process.env.TEST_VERSION || "1.21.4";
const FACING = ["north", "south", "west", "east"], TYPE = ["single", "left", "right"];

async function createWorld({ size = 4, spawn = new Vec3(8, 65, 8) } = {}) {
  const registry = require("prismarine-registry")(VERSION), Chunk = require("prismarine-chunk")(registry), Item = require("prismarine-item")(registry);
  const chunks = new Map(), chunkOf = (x, z) => chunks.get(`${x >> 4},${z >> 4}`), id = n => registry.blocksByName[n].defaultState;
  const setState = (x, y, z, s) => { chunkOf(x, z)?.setBlockStateId(new Vec3(x & 15, y, z & 15), s); for (const p of players.values()) p.client?.write("block_change", { location: { x, y, z }, type: s }); };
  const players = new Map(), chests = new Map(), figures = new Map(), log = { chat: [], tossed: [], opened: 0, logins: 0 };
  for (let cx = -size; cx <= size; cx++) for (let cz = -size; cz <= size; cz++) {
    const c = new Chunk({ minY: -64, worldHeight: 384 }), p = new Vec3(0, 0, 0);
    for (p.x = 0; p.x < 16; p.x++) for (p.z = 0; p.z < 16; p.z++) for (p.y = 60; p.y <= 64; p.y++) c.setBlockStateId(p, id(p.y === 64 ? "grass_block" : "stone"));
    chunks.set(`${cx},${cz}`, c);
  }
  const set = (x, y, z, name) => setState(x, y, z, id(name));
  const item = (name, count = 1) => new Item(registry.itemsByName[name].id, count);
  function box(...inside) {
    const i = item("shulker_box"); i.components = [{ type: "container", data: { contents: inside.map(x => Item.toNotch(x)) } }]; i.componentMap = new Map(i.components.map(c => [c.type, c])); return i;
  }
  const lay = (slots, list) => { list.forEach((i, n) => { slots[n] = Array.isArray(i) ? item(...i) : i; }); return slots; };
  // single chest or barrel
  function chest(x, y, z, list = [], { block = "chest", title = "Chest" } = {}) { set(x, y, z, block); const c = { slots: lay(Array(27).fill(null), list), title }; chests.set(`${x},${y},${z}`, c); return c; }
  // a double chest facing north: its left half has the neighbour to the east
  function double(x, y, z, list = [], { title = "Large Chest", block = "chest" } = {}) {
    const min = registry.blocksByName[block].minStateId, st = type => min + FACING.indexOf("north") * 6 + TYPE.indexOf(type) * 2 + 1;
    setState(x, y, z, st("left")); setState(x + 1, y, z, st("right"));
    const c = { slots: lay(Array(54).fill(null), list), title }; chests.set(`${x},${y},${z}`, c); chests.set(`${x + 1},${y},${z}`, c); return c;
  }
  const port = await new Promise(done => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version: VERSION, port, host: "127.0.0.1", validateChannelProtocol: false });
  let tp = 1, entity = 1000;
  const same = (a, b) => a && b && a.type === b.type && JSON.stringify(a.components || []) === JSON.stringify(b.components || []);
  const less = (i, n) => { if (i.count <= n) return null; const j = copy(i); j.count = i.count - n; return j; };
  const copy = i => { if (!i) return null; const j = new Item(i.type, i.count); if (i.components) { j.components = i.components; j.componentMap = i.componentMap; } return j; };
  const some = (i, n) => { const j = copy(i); j.count = n; return j; };
  const say = (p, text) => p.client?.write("system_chat", { content: { type: "string", value: text }, isActionBar: false });
  const move = (p, to) => { p.pos = to.clone(); p.client?.write("position", { teleportId: tp++, x: to.x + 0.5, y: to.y, z: to.z + 0.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} }); };
  const bag = p => p.client?.write("window_items", { windowId: 0, stateId: 1, items: p.slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(p.cursor) });
  const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  // Players who only stand somewhere: the owner, a stranger.
  function show(p, f) {
    p.client?.write("player_info", { action: registry.version[">="]("1.21.3") ? { _value: 9, add_player: true, update_listed: true } : 9, data: [{ uuid: uuid(f.id), player: { name: f.name, properties: [] }, listed: 1, gamemode: 0, latency: 1 }] });
    if (f.pos) p.client?.write("spawn_entity", { entityId: f.id, objectUUID: uuid(f.id), type: registry.entitiesByName.player.id, x: f.pos.x + 0.5, y: f.pos.y, z: f.pos.z + 0.5, pitch: 0, yaw: 0, headPitch: 0, objectData: 0, velocityX: 0, velocityY: 0, velocityZ: 0, velocity: { x: 0, y: 0, z: 0 } });
  }
  function figure(name, pos) {
    let f = figures.get(name.toLowerCase());
    if (f) { for (const p of players.values()) p.client?.write("entity_destroy", { entityIds: [f.id] }); f.pos = pos; } else { f = { id: ++entity, name, pos }; figures.set(name.toLowerCase(), f); }
    for (const p of players.values()) show(p, f); return f;
  }
  const hide = name => { const f = figures.get(name.toLowerCase()); if (f) { f.pos = null; for (const p of players.values()) p.client?.write("entity_destroy", { entityIds: [f.id] }); } };
  const requests = [];   // { from, to, here }
  // The owner's side: /tpahere pulls the bot over, /tpa goes to it.
  const pull = (owner, name) => { requests.push({ from: owner, to: name, here: true }); say(players.get(name), `${owner} has requested that you teleport to them.`); };
  const come = (owner, name) => { requests.push({ from: owner, to: name, here: false }); say(players.get(name), `${owner} has requested to teleport to you.`); };
  const w = { log, players, registry, Item, port, VERSION, spawn, item, box, chest, double, set, figure, hide, pull, come, answer: null, home: null,
    kick: name => players.get(name)?.client?.end("bye"), ouch: (name, h) => players.get(name)?.client?.write("update_health", { health: h, food: 20, foodSaturation: 5 }),
    give: (name, slot, i) => { const p = player(name); p.slots[slot] = i; bag(p); }, teleport: (name, to) => move(player(name), to), player: name => player(name), say: (name, text) => say(players.get(name), text),
    close() { server.close(); } };
  const player = name => { if (!players.has(name)) players.set(name, { name, pos: spawn.clone(), slots: Array(46).fill(null), cursor: null, open: null, client: null }); return players.get(name); };

  server.on("playerJoin", c => {
    const p = player(c.username); p.client = c; p.cursor = null; p.open = null; log.logins++;
    c.write("login", { ...registry.loginPacket, entityId: 1 });
    for (const [k, chunk] of chunks) { const [x, z] = k.split(",").map(Number); c.write("map_chunk", { x, z, groundUp: true, heightmaps: registry.version[">="]("1.21.5") ? [] : { type: "compound", name: "", value: {} }, chunkData: chunk.dump(), blockEntities: [], ...chunk.dumpLight() }); }
    c.write("update_health", { health: 20, food: 20, foodSaturation: 5 }); move(p, p.pos); bag(p);
    for (const f of figures.values()) show(p, f);
    const moved = q => { p.pos = new Vec3(Math.floor(q.x), Math.round(q.y), Math.floor(q.z)); }; c.on("position", moved); c.on("position_look", moved);
    c.on("end", () => { if (p.client === c) p.client = null; if (p.cursor) { const s = p.slots.findIndex((i, n) => n >= 9 && !i); if (s >= 0) p.slots[s] = p.cursor; p.cursor = null; } });
    const window = () => { const o = p.open; c.write("window_items", { windowId: 5, stateId: 1, items: [...o.slots, ...p.slots.slice(9, 45)].map(i => Item.toNotch(i)), carriedItem: Item.toNotch(p.cursor) }); };
    c.on("block_place", q => {
      const o = chests.get(`${q.location.x},${q.location.y},${q.location.z}`); if (!o || o.locked) return; p.open = o; log.opened++;
      c.write("open_window", { windowId: 5, inventoryType: o.slots.length === 54 ? 5 : 2, windowTitle: { type: "string", value: o.title } }); window(); w.onOpen?.(p, o);
    });
    c.on("close_window", () => { p.open = null; if (p.cursor) { const s = p.slots.findIndex((i, n) => n >= 9 && n < 45 && !i); p.slots[s] = p.cursor; p.cursor = null; } bag(p); });
    c.on("window_click", q => {
      const o = q.windowId === 5 ? p.open : null; if (q.windowId === 5 && !o) return;
      const top = o ? o.slots.length : 0, ref = s => o ? s < top ? [o.slots, s] : [p.slots, s - top + 9] : [p.slots, s], done = () => o ? window() : bag(p);
      if (q.slot < 0) { if (q.slot === -999 && q.mode === 0 && p.cursor) { log.tossed.push(p.cursor); p.cursor = null; } return done(); }
      const [list, s] = ref(q.slot), here = list[s];
      if (q.mode === 0 && q.mouseButton === 0) {
        if (same(p.cursor, here)) { const n = Math.min(p.cursor.count, here.stackSize - here.count); list[s] = some(here, here.count + n); p.cursor = less(p.cursor, n); } else { list[s] = p.cursor; p.cursor = here; }
      } else if (q.mode === 0) {
        if (!p.cursor && here) { const n = Math.ceil(here.count / 2); p.cursor = some(here, n); list[s] = less(here, n); }
        else if (p.cursor && !here) { list[s] = some(p.cursor, 1); p.cursor = less(p.cursor, 1); }
        else if (same(p.cursor, here) && here.count < here.stackSize) { list[s] = some(here, here.count + 1); p.cursor = less(p.cursor, 1); }
      } else if (q.mode === 1 && here && o) {
        const to = list === o.slots ? p.slots : o.slots, order = to === p.slots ? [...Array(36).keys()].map(n => 44 - n) : [...to.keys()]; let left = here;
        for (const n of order) if (left && same(to[n], left) && to[n].count < left.stackSize) { const k = Math.min(left.count, left.stackSize - to[n].count); to[n] = some(to[n], to[n].count + k); left = less(left, k); }
        if (left) { const n = order.find(n => !to[n]); if (n !== undefined) { to[n] = left; left = null; } }
        list[s] = left;
      } else if (q.mode === 4 && here && !p.cursor) { const n = q.mouseButton === 1 ? here.count : 1; log.tossed.push(some(here, n)); list[s] = less(here, n); }
      done();
    });
    const said = m => {
      log.chat.push(`${p.name}: ${m}`); if (w.answer?.(p, m)) return;
      const [cmd, who] = m.split(" ");
      if (cmd === "/tpaccept") {
        const k = requests.findIndex(r => r.to.toLowerCase() === p.name.toLowerCase() && r.from.toLowerCase() === String(who).toLowerCase()); if (k < 0) return say(p, "You do not have a pending request.");
        const r = requests.splice(k, 1)[0], f = figures.get(r.from.toLowerCase());
        if (r.here) return setTimeout(() => move(p, f.pos.offset(1, 0, 0)), 200);
        if (f) return figure(f.name, p.pos.offset(2, 0, 0));
        const other = players.get(r.from); if (other) setTimeout(() => move(other, p.pos.offset(1, 0, 0)), 200);
      } else if (cmd === "/tpa") {
        const f = figures.get(String(who).toLowerCase());
        if (f) { if (f.accepts) setTimeout(() => move(p, f.pos.offset(1, 0, 0)), 200); return; }
        const other = players.get(who); if (other) { requests.push({ from: p.name, to: who, here: false }); say(other, `${p.name} has requested to teleport to you.`); }
      } else if (/^\/home/.test(cmd) && w.home) setTimeout(() => move(p, w.home), 200);
    };
    c.on("chat_command", q => said(`/${q.command}`)); c.on("chat_command_signed", q => said(`/${q.command}`)); c.on("chat_message", q => said(q.message));
  });
  return w;
}
module.exports = { createWorld, VERSION };
