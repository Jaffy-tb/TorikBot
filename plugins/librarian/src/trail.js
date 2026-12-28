// The route the bot walked, to walk back the same way when the pathfinder finds no path.
// Same as core's trade/trail.js, with one change (the owner, 2026-12-17: the librarian walked back
// "1226 steps" from the storage chests for 12 minutes while the Protection chest ran empty):
// the walk back takes the SHORTEST stretch of the recorded route between the bot and the
// target, not the stretch to the single point nearest the target, which could be far back in
// the trail and replay every villager visit since then.
const { Vec3 } = require("vec3");
const wait = ms => new Promise(r => setTimeout(r, ms));
const STEP = 0.8, MAX = 4000;
const lib = name => require("./core-lib")(name);

function onLadder(bot) {
  try { const b = bot.blockAt(bot.entity.position.floored()); return !!b && /ladder|vine|scaffolding/.test(b.name); } catch { return false; }
}

// Pick the stretch [from, to] of points: `to` near the target, `from` near the bot, as few
// steps apart as possible. Points within 2 blocks of the best distance count as "near".
function pickRoute(points, me, T) {
  let bestT = Infinity, bestM = Infinity;
  for (const p of points) { bestT = Math.min(bestT, p.distanceTo(T)); bestM = Math.min(bestM, p.distanceTo(me)); }
  const nearT = [], nearM = [];
  points.forEach((p, i) => { if (p.distanceTo(T) <= bestT + 2) nearT.push(i); if (p.distanceTo(me) <= bestM + 2) nearM.push(i); });
  let k = nearT[0], j = nearM[0], gap = Infinity;
  // Both lists are sorted by index: walk them together for the closest pair.
  for (let a = 0, b = 0; a < nearT.length && b < nearM.length;) {
    const d = Math.abs(nearT[a] - nearM[b]);
    if (d < gap) { gap = d; k = nearT[a]; j = nearM[b]; }
    if (nearT[a] < nearM[b]) a++; else b++;
  }
  return { k, j };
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

  async function retrace(target, { check = () => {}, say = () => {}, ms = 120000 } = {}) {
    note();
    if (points.length < 2 || !target) return { moved: 0, reason: "no route walked yet" };
    const T = new Vec3(target.x, target.y, target.z), me = bot.entity.position;
    const { k, j } = pickRoute(points, me, T);
    if (points[k].distanceTo(T) > me.distanceTo(T) - 2) return { moved: 0, reason: "the route walked doesn't get closer" };
    const route = j > k ? points.slice(k, j + 1).reverse() : points.slice(j, k + 1);
    const { straightWalk } = lib("open");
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

module.exports = { makeTrail, pickRoute };
