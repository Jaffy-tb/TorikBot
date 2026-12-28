"use strict";
// rc.107 tests: a tiny server in a process of its own, so its packets are written with the stock
// protocol (light as lists of numbers), sending the columns of light-world.js and two light updates.
const net = require("node:net");
const mc = require("minecraft-protocol");
const world = require("./light-world");

const version = process.argv[2];
const registry = require("prismarine-registry")(version);

(async () => {
  const port = await new Promise(done => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
  const server = mc.createServer({ "online-mode": false, version, port, host: "127.0.0.1", validateChannelProtocol: false });
  server.on("playerJoin", c => {
    c.write("login", { ...registry.loginPacket, entityId: 1 });
    for (const [cx, cz] of world.COLUMNS) {
      const chunk = world.build(registry, cx, cz);
      c.write("map_chunk", { x: cx, z: cz, heightmaps: registry.version[">="]("1.21.5") ? [] : { type: "compound", name: "", value: {} }, chunkData: chunk.dump(), blockEntities: [], ...chunk.dumpLight() });
    }
    for (const u of world.updates(registry)) c.write("update_light", u);
    c.write("update_health", { health: 20, food: 20, foodSaturation: 5 });
    c.write("position", { teleportId: 1, x: 8.5, y: 64, z: 8.5, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: {} });
  });
  server.on("error", e => process.send({ error: e.message }));
  setTimeout(() => process.send({ port }), 200);
  process.on("message", m => { if (m === "stop") { try { server.close(); } catch {} process.exit(0); } });
  process.on("disconnect", () => process.exit(0));
})().catch(e => { process.send({ error: e.message }); process.exit(1); });
