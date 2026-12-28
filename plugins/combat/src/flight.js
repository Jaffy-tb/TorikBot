// Flight: no gravity, the bot hovers and moves in a straight line to where it is sent.
const { Vec3 } = require("vec3");
const { at } = require("./text");
const HALF = 0.3, HEIGHTS = [0, 0.9, 1.75];
// The server kicks a player who hasn't sunk for 4 seconds: sink a little now and then.
const DIP = 0.05, DIP_EVERY = 30;

module.exports = function createFlight(guard) {
  const { bot } = guard;
  let gravity = null, target = null, ticks = 0, dipped = 0;
  const self = { label: "Flight", on: o => o.flight, run, stop, drop: () => { target = null; }, to, up, target: () => target, dipping: () => dipped > 0 };

  const loaded = p => !!bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  function clear(p) {
    for (const h of HEIGHTS) for (const x of [-HALF, HALF]) for (const z of [-HALF, HALF]) {
      const b = bot.blockAt(new Vec3(Math.floor(p.x + x), Math.floor(p.y + h), Math.floor(p.z + z)));
      if (!b || b.boundingBox !== "empty") return false;   // unloaded ground counts as solid
    }
    return true;
  }
  function run(o) {
    const me = bot.entity;
    if (gravity === null) { gravity = bot.physics.gravity; ticks = 0; }
    bot.physics.gravity = 0; me.velocity.set(0, 0, 0);
    if (dipped) { me.position.y += dipped; dipped = 0; }
    if (target) move(o.flightSpeed / 20);
    if (o.flightAntiKick && ++ticks % DIP_EVERY === 0 && clear(me.position.offset(0, -DIP, 0))) { me.position.y -= DIP; dipped = DIP; }
    return 1;
  }
  function move(step) {
    const p = bot.entity.position, way = target.minus(p), left = way.norm();
    if (left <= 0.3) { guard.tell(`Flight: arrived at ${at(target)}`, "info"); target = null; return; }
    const ahead = p.plus(way.scaled(Math.min(step, left) / left)), above = p.offset(0, step, 0);
    if (clear(ahead)) p.update(ahead);
    else if (loaded(ahead) && clear(above)) p.update(above);   // over a wall, but not up into the sky at the edge of the loaded world
    else { guard.tell(`Flight: blocked at ${at(p)}; stopped`); target = null; }
  }
  function to(x, y, z) { target = new Vec3(Math.floor(x) + 0.5, y, Math.floor(z) + 0.5); }
  function up(blocks) { target = (target || bot.entity.position).offset(0, blocks, 0); }
  function stop() {
    if (gravity !== null && bot.physics) bot.physics.gravity = gravity;
    if (dipped && bot.entity?.position) bot.entity.position.y += dipped;
    gravity = null; target = null; dipped = 0;
  }
  return self;
};
