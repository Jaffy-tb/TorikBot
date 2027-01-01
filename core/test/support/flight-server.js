"use strict";
// A made-up server for the flight tests, with the game's own rules for falling, floating, the void
// and flying (written from how the game behaves). In a process of its own when run directly.
//   rules: { allowFlight, fly: "yes" | "no" | "none", pull: pulls back whoever flies, kick }
const net = require("node:net");
const mc = require("minecraft-protocol");
const { Vec3 } = require("vec3");

async function createFlightServer({ version = "1.21.4", world = "overworld", blocks = () => null, size = 3, spawn = { x: 8.5, y: 65, z: 8.5 }, rules = {} } = {}) {
  const registry = require("prismarine-registry")(version), Chunk = require("prismarine-chunk")(registry);
  const end = world === "the_end", minY = end ? 0 : -64, worldHeight = end ? 256 : 384;
  const sid = name => registry.blocksByName[name].defaultState, chunks = new Map(), v = new Vec3(0, 0, 0);
  for (let cx = -size; cx <= size; cx++) for (let cz = -size; cz <= size; cz++) {
    const c = new Chunk({ minY, worldHeight });
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (const [y1, y2, name] of blocks(cx * 16 + x, cz * 16 + z) || []) for (let y = y1; y <= y2; y++) { v.x = x; v.y = y; v.z = z; c.setBlockStateId(v, sid(name)); }
    chunks.set(`${cx},${cz}`, c);
  }
  const at = (x, y, z) => { const c = chunks.get(`${x >> 4},${z >> 4}`); if (!c || y < minY || y >= minY + worldHeight) return 0; v.x = x & 15; v.y = y; v.z = z & 15; return c.getBlockStateId(v); };
  const solid = (x, y, z) => registry.blocksByStateId[at(x, y, z)]?.boundingBox === "block";
  const lava = (x, y, z) => registry.blocksByStateId[at(x, y, z)]?.name === "lava";
  const set = (x, y, z, name) => { const c = chunks.get(`${x >> 4},${z >> 4}`); v.x = x & 15; v.y = y; v.z = z & 15; c.setBlockStateId(v, sid(name)); player?.c.write("block_change", { location: { x, y, z }, type: sid(name) }); };
  const port = await new Promise(done => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version, port, host: "127.0.0.1", validateChannelProtocol: false });
  const log = { chat: [], hurt: [], kicks: [], pulls: 0, deaths: 0, track: [], flew: 0, insideBlock: 0, fastest: 0 };
  let player = null, tp = 1;
  const abilities = p => p.c.write("abilities", { flags: (p.flying ? 2 : 0) | (p.mayfly ? 4 : 0), flyingSpeed: 0.05, walkingSpeed: 0.1 });
  const teleport = (q, p = player) => { p.pos = new Vec3(q.x, q.y, q.z); p.fall = 0; p.c.write("position", { teleportId: ++tp, x: q.x, y: q.y, z: q.z, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} }); };
  const kick = (p, text) => { log.kicks.push(text); p.gone = true; p.c.end(registry.version[">="]("1.20.3") ? JSON.stringify({ text }) : JSON.stringify({ text })); };
  const hurt = (p, n, why) => { n = Math.floor(n); if (n <= 0) return; log.hurt.push([why, n]); p.health = Math.max(0, p.health - n); p.c.write("update_health", { health: p.health, food: 20, foodSaturation: 5 }); if (!p.health) { log.deaths++; } };
  function moved(p, q, onGround) {
    if (p.gone) return;
    const was = p.pos, dy = q.y - was.y, far = Math.hypot(q.x - was.x, q.z - was.z);
    p.pos = new Vec3(q.x, q.y, q.z); p.moves++; log.track.push([q.x, q.y, q.z]); if (log.track.length > 20000) log.track.splice(0, 10000);
    log.fastest = Math.max(log.fastest, Math.hypot(far, dy > 0 ? dy : 0));
    if (solid(Math.floor(q.x), Math.floor(q.y + 0.01), Math.floor(q.z)) || solid(Math.floor(q.x), Math.floor(q.y + 1.7), Math.floor(q.z))) log.insideBlock++;
    let near = false;
    for (const a of [-0.36, 0.36]) for (const b of [-0.36, 0.36]) for (let y = Math.floor(q.y - 0.55); y <= Math.floor(q.y + 1.86); y++) if (at(Math.floor(q.x + a), y, Math.floor(q.z + b))) near = true;
    const floating = dy >= -0.03125 && !near;
    if (floating) log.flew += far;
    const splash = registry.blocksByStateId[at(Math.floor(q.x), Math.floor(q.y), Math.floor(q.z))]?.name === "water"; if (splash) p.fall = 0;   // water, however shallow, breaks a fall
    // Falling: hurt on landing for every block beyond three; rising wipes it out; so does the right to fly.
    if (onGround) { if (p.fall > 3 && !p.mayfly) hurt(p, Math.ceil(p.fall - 3), "fall"); p.fall = 0; } else if (dy < 0 && !splash) p.fall -= dy;
    if (dy > 0) p.fall = 0;
    // Open wings (glide-server.js): no fall while it sinks slowly, and no floating.
    p.ground = onGround; if (p.gliding) { p.floating = p.hangs = false; if (dy > -0.5) p.fall = Math.min(p.fall, 1); if (onGround) p.landed(dy); return; }
    p.hangs = floating && !p.mayfly;
    if (near && onGround) p.safe = p.pos.clone();
    p.floating = floating && !p.mayfly && !rules.allowFlight;
  }
  server.on("playerJoin", c => {
    const p = player = { c, name: c.username, pos: new Vec3(spawn.x, spawn.y, spawn.z), health: 20, fall: 0, air: 0, moves: 0, float: 0, floating: false, mayfly: false, flying: false, safe: null };
    const order = ["overworld", "overworld_caves", "the_end", "the_nether"];
    c.write("login", { ...registry.loginPacket, entityId: 1, ...(end ? { worldState: { ...registry.loginPacket.worldState, dimension: order.indexOf(world), name: `minecraft:${world}` } } : {}) });
    abilities(p);
    const sendWorld = empty => { for (const [k, was] of chunks) { const chunk = empty ? new Chunk({ minY, worldHeight }) : was; const [x, z] = k.split(",").map(Number); c.write("map_chunk", { x, z, groundUp: true, heightmaps: registry.version[">="]("1.21.5") ? [] : { type: "compound", name: "", value: {} }, chunkData: chunk.dump(), blockEntities: [], ...chunk.dumpLight() }); } };
    // rules.lobby: like a login plugin, it waits in an empty world first, falling, and gets to the real one after that long.
    p.sendWorld = sendWorld; sendWorld(!!rules.lobby);
    if (rules.lobby) setTimeout(() => { if (p.gone) return; c.write("respawn", { worldState: { ...registry.loginPacket.worldState, ...(end ? { dimension: order.indexOf(world), name: `minecraft:${world}` } : {}) }, copyMetadata: 3 }); setTimeout(() => { if (p.gone) return; sendWorld(false); teleport(spawn, p); c.write("update_health", { health: 20, food: 20, foodSaturation: 5 }); api.arrived = true; }, 300); }, rules.lobby);
    c.write("update_health", { health: 20, food: 20, foodSaturation: 5 });
    teleport(rules.lobby ? { x: 0.5, y: 100, z: 0.5 } : api.rejoin || p.pos, p);
    const flag = q => q.onGround ?? !!q.flags?.onGround;
    api.onJoin?.(p);
    c.on("position", q => moved(p, q, flag(q))); c.on("position_look", q => moved(p, q, flag(q)));
    c.on("flying", q => { if (flag(q) && p.fall > 3 && !p.mayfly) hurt(p, Math.ceil(p.fall - 3), "fall"); if (flag(q)) p.fall = 0; });
    c.on("abilities", q => { p.flying = !!(q.flags & 2) && p.mayfly; });
    const said = m => {
      log.chat.push(m);
      const tell = text => c.write("system_chat", { content: { type: "string", value: text }, isActionBar: false });
      if (m === "/fly") { if (rules.fly === "yes") { p.mayfly = !p.mayfly; p.flying = false; abilities(p); } else tell(rules.fly === "no" ? "You do not have permission to use this command." : "Unknown command. Type \"/help\" for help."); }
      if (m === "/home") {
        // rules.still: it takes that long, and moving calls it off.
        if (rules.still) { const from = p.pos.clone(), t0 = Date.now(), t = setInterval(() => { if (p.gone) clearInterval(t); else if (p.pos.distanceTo(from) > 0.05) { clearInterval(t); log.calledOff = (log.calledOff || 0) + 1; tell("Teleport called off: you moved."); } else if (Date.now() - t0 > rules.still) { clearInterval(t); teleport(spawn, p); } }, 50); }
        else if (rules.home === "never") tell("You have no home here"); else setTimeout(() => teleport(spawn, p), rules.home || 300); }
      // rules.rtp: a place, in a new world when it says so.
      if ((m === "/rtp" && !rules.rtp) || m === "/spawn") tell("Unknown command. Type \"/help\" for help.");
      if (m === "/rtp" && rules.rtp) setTimeout(() => { if (rules.rtp.newWorld) c.write("respawn", { worldState: { ...registry.loginPacket.worldState, ...(end ? { dimension: order.indexOf(world), name: `minecraft:${world}` } : {}) }, copyMetadata: 3 }); setTimeout(() => { if (rules.rtp.newWorld) { sendWorld(false); c.write("update_health", { health: 20, food: 20, foodSaturation: 5 }); } teleport(rules.rtp, p); }, 100); }, 300);
    };
    c.on("chat_command", q => said("/" + q.command)); c.on("chat_command_signed", q => said("/" + q.command)); c.on("chat_message", q => said(q.message));
    // Twenty times a second: too long in the air, the void, lava.
    const t = setInterval(() => {
      if (p.gone) return clearInterval(t);
      p.air = p.hangs ? p.air + 1 : 0;
      if (rules.pull && p.air >= 6) { log.pulls++; p.air = 0; p.hangs = p.floating = false; teleport(p.safe || p.pos, p); return; }
      if (rules.kick && p.air >= 10) { clearInterval(t); return kick(p, rules.kick); }
      if (p.floating) { if (++p.float > 80) { clearInterval(t); return kick(p, "Flying is not enabled on this server"); } } else p.float = 0;
      if (p.health && p.pos.y < minY - 64 && ++p.void % 10 === 0) hurt(p, 4, "void");
      if (p.health && lava(Math.floor(p.pos.x), Math.floor(p.pos.y), Math.floor(p.pos.z)) && (p.burn = (p.burn || 0) + 1) % 10 === 0) hurt(p, 4, "lava");
    }, 50);
    p.void = 0;
    c.on("end", () => { clearInterval(t); p.gone = true; });
  });
  // Like a proxy: a login to an empty world of its own, near 0, 0, and later one back to where the bot was.
  const move = (empty, to) => { player.c.write("login", { ...registry.loginPacket, entityId: 1 }); player.sendWorld(empty); teleport(to); };
  const api = { park() { player.was = player.pos.clone(); move(true, { x: 0.5, y: 120, z: 0.5 }); }, bringBack() { move(false, player.was); }, port, version, log, rules, set, at, registry, get player() { return player; }, teleport,
    grant(on) { player.mayfly = on; if (!on) player.flying = false; abilities(player); },
    close() { try { server.close(); } catch {} } };
  return api;
}
module.exports = { createFlightServer };
