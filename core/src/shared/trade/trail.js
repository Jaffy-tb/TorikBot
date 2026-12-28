// Shared by the trading and librarian plugins (core/src/shared/trade, via ctx.lib.trade).
// The route the bot really walked during a job, so it can walk back the same way when the
// pathfinder finds no path back (the owner, 2026-12-13: the trading bot pathed up to the
// dumpchest and then "No path to the goal!" for the supply chests and the villager hall).
// Points are recorded while the bot stands on the ground or holds a ladder; a teleport
// (a jump of more than 8 blocks) starts a new trail.
const { Vec3 } = require("vec3");
const wait = ms => new Promise(r => setTimeout(r, ms));
const STEP = 0.8, MAX = 4000;

function onLadder(bot) {
  try { const b = bot.blockAt(bot.entity.position.floored()); return !!b && /ladder|vine|scaffolding/.test(b.name); } catch { return false; }
}

function makeTrail(bot) {
  const points = [];
  const note = () => {
    const p = bot.entity?.position; if (!p) return;
    const last = points[points.length - 1];
    if (last && last.distanceTo(p) > 8) points.length = 0;            // teleported
    else if (last && last.distanceTo(p) < STEP) return;
    if (!(bot.entity.onGround || onLadder(bot))) return;
    points.push(new Vec3(p.x, p.y, p.z));
    if (points.length > MAX) points.splice(0, points.length - MAX);
  };
  note();
  bot.on?.("move", note);
  const stop = () => bot.removeListener?.("move", note);

  // Walk back along the trail toward `target` ({x,y,z}): from the trail point nearest the
  // bot to the one nearest the target. Returns { moved, reason }.
  async function retrace(target, { check = () => {}, say = () => {}, ms = 120000 } = {}) {
    note();
    if (points.length < 2 || !target) return { moved: 0, reason: "no route walked yet" };
    const T = new Vec3(target.x, target.y, target.z), me = bot.entity.position;
    let k = 0, j = points.length - 1;
    for (let i = 0; i < points.length; i++) if (points[i].distanceTo(T) < points[k].distanceTo(T)) k = i;
    for (let i = points.length - 1; i >= 0; i--) if (points[i].distanceTo(me) < points[j].distanceTo(me)) j = i;
    if (points[k].distanceTo(T) > me.distanceTo(T) - 2) return { moved: 0, reason: "the route walked doesn't get closer" };
    const route = j > k ? points.slice(k, j + 1).reverse() : points.slice(j, k + 1);
    const { straightWalk } = require("../open");
    say(`no path from ${fmt(me)}; walking back the way it came (${route.length} steps)`, "info");
    const start = Date.now(), from = me.clone();
    for (const p of route) {
      check();
      if (Date.now() - start > ms) return { moved: from.distanceTo(bot.entity.position), reason: "retracing took too long" };
      const here = bot.entity.position;
      if (here.distanceTo(p) < 0.5) continue;
      const flat = Math.hypot(p.x - here.x, p.z - here.z);
      if (flat < 0.5 && Math.abs(p.y - here.y) > 0.4) { if (!(await ladder(bot, p))) return { moved: from.distanceTo(bot.entity.position), reason: `stuck on the ladder at ${fmt(here)}` }; continue; }
      const r = await straightWalk(bot, p, 4000);
      if (!r.arrived) return { moved: from.distanceTo(bot.entity.position), reason: r.stopped || `stuck at ${fmt(bot.entity.position)}` };
    }
    return { moved: from.distanceTo(bot.entity.position), reason: null };
  }
  return { points, note, stop, retrace };
}

// Climb (jump held) or slide down (nothing held) a ladder to p.y.
async function ladder(bot, p, ms = 6000) {
  const up = p.y > bot.entity.position.y, end = Date.now() + ms;
  try {
    bot.clearControlStates?.();
    if (up) bot.setControlState("jump", true);
    while (Date.now() < end) {
      const y = bot.entity.position.y;
      if (up ? y >= p.y - 0.2 : y <= p.y + 0.2) return true;
      await wait(50);
    }
    return false;
  } finally { try { bot.clearControlStates(); } catch {} }
}
const fmt = p => `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}`;

module.exports = { makeTrail };
