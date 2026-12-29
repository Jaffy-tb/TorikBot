// Keep a bot at one spot: the Mob farm AFK spot and the XP farm stand spot (moved here from
// the mob farm runner in core rc.43 so both plugins share it). Walks back with no digging or
// block placing (it must never break the farm); when the spot is further than walkMax it
// runs the return command (e.g. /home farm), standing still for the warm-up, then walks
// the last bit. Walking pace follows the bot speed setting (core wraps setMovements).
//
// keeper(bot, { goals, interrupted, status(status, detail, kind), tell(text, kind), nap })
//   c = { spot: {x,y,z}, tolerance, walkMax, returnCommand, returnWaitSeconds }
//   .distance(c) -> { flat, dy, all }   .atSpot(c)   .walk(c, ms)   .goTo(c, why) (throws why not)
const { Vec3 } = require("vec3");
const { teleportStill } = require("./teleport");
const { missing, worldOf } = require("./commands");
const wait = ms => new Promise(r => setTimeout(r, ms));
const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;

const { walkLimit } = require("./walk-limit");
function keeper(bot, { goals, interrupted = () => false, status = () => {}, tell = () => {}, nap = wait } = {}) {
  const center = c => new Vec3(c.spot.x + 0.5, c.spot.y, c.spot.z + 0.5);
  function distance(c) {
    const p = bot.entity.position, s = c.spot;
    return { flat: Math.hypot(p.x - (s.x + 0.5), p.z - (s.z + 0.5)), dy: Math.abs(p.y - s.y), all: p.distanceTo(center(c)) };
  }
  const atSpot = c => { const d = distance(c); return d.flat <= Math.max(0.7, (c.tolerance ?? 1) + 0.3) && d.dy < 1.5; };

  async function walk(c, ms) {
    if (!bot.pathfinder) throw new Error("pathfinder is not loaded on this bot");
    const before = bot.pathfinder.movements;
    try {
      try {
        const { Movements } = require("mineflayer-pathfinder");
        const m = new Movements(bot);
        m.canDig = false; m.allow1by1towers = false; m.allowParkour = false; m.scafoldingBlocks = [];
        bot.pathfinder.setMovements(m);
      } catch {}
      await walkLimit(bot, ms).race(bot.pathfinder.goto(new goals.GoalBlock(c.spot.x, c.spot.y, c.spot.z)));
    } finally {
      try { bot.pathfinder.setGoal(null); bot.clearControlStates?.(); } catch {}
      if (before) try { bot.pathfinder.setMovements(before); } catch {}
    }
  }

  async function goTo(c, why) {
    const name = c.spotName || "the spot";
    let d = distance(c).all;
    if (d > c.walkMax) {
      if (!c.returnCommand) throw new Error(`${Math.round(d)} blocks from ${name}, further than it walks (${c.walkMax}); set a return command like /home farm`);
      status("returning", `${why ? why + "; " : ""}${Math.round(d)} blocks from ${name}: ${c.returnCommand}`, "info");
      const moved = await teleportStill(bot, c.returnCommand, { waitMs: ((c.returnWaitSeconds ?? 10) + 15) * 1000, interrupted, say: tell });
      if (interrupted()) return;
      if (!moved && missing(bot, c.returnCommand) && worldOf(bot) !== "the_end") {   // no such command on this server: on foot, if it isn't too far
        const r = await require("./hike").hike(bot, c.spot, { interrupted }); if (interrupted()) return;
        if (!r.ok) throw new Error(`this server doesn't let the bot use ${c.returnCommand}, and it couldn't walk back: ${r.why}`);
      } else if (!moved) throw new Error(`${c.returnCommand} didn't move the bot (cooldown, combat, or it moved during the warm-up)`);
      try { await Promise.race([bot.waitForChunksToLoad?.(), nap(8000)]); } catch {}
      await nap(1000);
      d = distance(c).all;
      if (d > c.walkMax) throw new Error(`${c.returnCommand} landed ${Math.round(d)} blocks from ${name} ${fmt(c.spot)}`);
    }
    if (atSpot(c)) return;
    status("returning", `${why ? why + "; " : ""}walking to ${name} ${fmt(c.spot)} (${Math.round(d)} blocks)`, d > 4 ? "info" : undefined);
    await walk(c, Math.max(20000, d * 1500));
    if (!atSpot(c)) throw new Error(`stopped ${distance(c).flat.toFixed(1)} blocks short of ${name}`);
  }
  return { distance, atSpot, walk, goTo };
}
module.exports = { keeper, fmt };
