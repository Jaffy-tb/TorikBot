"use strict";
// rc.108 tests: a tiny server in a process of its own, sending the columns of light-world.js (a
// stone floor at y 63) and spawning the bot on it. Told "far" over IPC it moves the bot to a spot
// with no chunk; told "near", back onto the floor.
const net = require("node:net");
const mc = require("minecraft-protocol");
const world = require("./light-world");

const version = process.argv[2];
const registry = require("prismarine-registry")(version);
let client = null, teleportId = 1;

function moveTo(x, y, z) {
  if (client) client.write("position", { teleportId: ++teleportId, x, y, z, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} });
}

(async () => {
  const port = await new Promise(done => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version, port, host: "127.0.0.1", validateChannelProtocol: false });
  server.on("playerJoin", c => {
    client = c;
    c.write("login", { ...registry.loginPacket, entityId: 1 });
    for (const [cx, cz] of world.COLUMNS) {
      const chunk = world.build(registry, cx, cz);
      c.write("map_chunk", { x: cx, z: cz, heightmaps: registry.version[">="]("1.21.5") ? [] : { type: "compound", name: "", value: {} }, chunkData: chunk.dump(), blockEntities: [], ...chunk.dumpLight() });
    }
    c.write("update_health", { health: 20, food: 20, foodSaturation: 5 });
    c.write("position", { teleportId: 1, x: 8.5, y: 64, z: 8.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} });
  });
  server.on("error", e => process.send({ error: e.message }));
  setTimeout(() => process.send({ port }), 200);
  process.on("message", m => {
    if (m === "far") moveTo(1000.5, 70, 1000.5);      // column 62 62: never sent
    else if (m === "near") moveTo(8.5, 66, 8.5);       // two blocks above the floor
    else if (m === "stop") { try { server.close(); } catch {} process.exit(0); }
  });
  process.on("disconnect", () => process.exit(0));
})().catch(e => { process.send({ error: e.message }); process.exit(1); });
