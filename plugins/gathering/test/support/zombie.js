// A zombie for the test server: walks at the bot, steps up one block, falls, can't climb, and hits
// for `hurt` about once a second when it gets close enough. It lives on the bot's side only.
const { Vec3 } = require("vec3");
module.exports = function zombie(w, at, { hurt = 1, name = "zombie", every = 1100 } = {}) {
  const mob = { id: 900 + Math.floor(Math.random() * 1000), name, type: "hostile", position: at.clone(), velocity: new Vec3(0, 0, 0), width: 0.6, height: 1.95, metadata: [] };
  const solid = (x, y, z) => { const n = w.get(Math.floor(x), Math.floor(y), Math.floor(z)); return !!n && !/^(air|cave_air|water|short_grass)$/.test(n); };
  const free = (x, y, z) => !solid(x, y, z) && !solid(x, y + 1, z);
  let last = 0; mob.hits = 0;
  w.bot.entities[mob.id] = mob; w.bot.emit("entitySpawn", mob);
  const step = setInterval(() => {
    const p = mob.position, b = w.log.pos, dx = b.x - p.x, dz = b.z - p.z, flat = Math.hypot(dx, dz);
    if (!solid(p.x, p.y - 0.1, p.z)) p.y = Math.floor(p.y - 0.1) + (solid(p.x, p.y - 1.1, p.z) ? 0 : 0);
    else if (flat > 0.6) for (const [x, z] of [[dx / flat, dz / flat], [Math.sign(dx), 0], [0, Math.sign(dz)]]) {
      const nx = p.x + x * 0.23, nz = p.z + z * 0.23;
      if (free(nx, p.y, nz)) { p.x = nx; p.z = nz; break; }
      if (free(nx, p.y + 1, nz) && !solid(p.x, p.y + 2, p.z)) { p.x = nx; p.z = nz; p.y += 1; break; }
    }
    // Like the game: its reach is a little over its own box, so a bot three blocks up is out of it.
    if (flat < 1.4 && Math.abs(b.y - p.y) < 2.1 && Date.now() - last > every && w.log.health > 0) { last = Date.now(); mob.hits++; w.health(Math.max(0, w.log.health - hurt)); }
  }, 100);
  mob.stop = () => { clearInterval(step); delete w.bot.entities[mob.id]; w.bot.emit("entityGone", mob); };
  return mob;
};
