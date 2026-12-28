// Shared by the trading and librarian plugins (core/src/shared/trade, via ctx.lib.trade).
// A box the job's walks must stay in (the owner, 2026-12-13: the trading bot found a path out of
// the trading hall into the wild and died). Built from the spots the job uses (supply
// chests, emerald/book chests, the hall spot) plus a margin. While a fenced walk runs, every
// block outside the box is off-limits to the pathfinder (cost 100 = never used), and a walk
// to a goal outside it is refused.
const key = p => `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}`;

const ok = p => p && [p.x, p.y, p.z].every(Number.isFinite);
const far = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));

// points: [{x,y,z}]; margin: blocks around them sideways; vMargin: up and down.
// grow(points, m) widens the box to take in more spots (villagers found later), m blocks around each.
function makeFence(points, { margin = 16, vMargin = 10 } = {}) {
  const ps = (points || []).filter(ok);
  if (!ps.length) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
  const add = (p, m, vm) => {
    min.x = Math.min(min.x, Math.floor(p.x) - m); min.y = Math.min(min.y, Math.floor(p.y) - vm); min.z = Math.min(min.z, Math.floor(p.z) - m);
    max.x = Math.max(max.x, Math.floor(p.x) + m + 1); max.y = Math.max(max.y, Math.floor(p.y) + vm + 1); max.z = Math.max(max.z, Math.floor(p.z) + m + 1);
  };
  for (const p of ps) add(p, margin, vMargin);
  const contains = p => !!p && p.x >= min.x && p.x < max.x && p.y >= min.y && p.y < max.y && p.z >= min.z && p.z < max.z;
  const grow = (more, m = 4) => { for (const p of (more || []).filter(ok)) add(p, m, Math.min(m, vMargin)); };
  return { min, max, contains, grow, describe: () => `${key(min)} to ${key({ x: max.x - 1, y: max.y - 1, z: max.z - 1 })}` };
}

// The walking area of a job. anchors = spots set on the job's page (supply chests, hall spot,
// a picked chest); extra = spots found by name (chests named "Emeralds", "Mending"...), kept only
// within reach (blocks, sideways) of an anchor so a same-named chest far away can't stretch
// the box. With no anchors at all, the box is around where the bot stands now.
// Returns { fence, outside } where outside says why the bot is too far away to start.
// home = { center, radius }: where the job looks for villagers; a bot standing in that area
// counts as inside (its spot joins the box), so a bot left in the hall can start.
function jobFence(bot, { anchors = [], extra = [], margin = 16, reach = 64, home = null } = {}) {
  if (!(margin > 0)) return { fence: null };
  const a = anchors.filter(ok), here = bot.entity.position;
  const base = a.length ? a : [here];
  const near = extra.filter(ok).filter(p => base.some(b => far(p, b) <= reach));
  const inHome = home && ok(home.center) && Math.hypot(here.x - home.center.x, here.y - home.center.y, here.z - home.center.z) <= home.radius;
  const fence = makeFence([...base, ...near, ...(inHome ? [here] : [])], { margin });
  if (fence.contains(here)) return { fence };
  const d = Math.round(Math.min(...base.map(b => Math.hypot(b.x - here.x, b.y - here.y, b.z - here.z))));
  return { fence, outside: `the bot is outside its walking area (${fence.describe()}), ${d} blocks from the nearest set spot. Bring it back first (for example /home), or raise "Walking area margin"` };
}

// Run fn() with the fence on the bot's pathfinder movements. If the bot already stands
// outside the fence (it's walking in from elsewhere), nothing is fenced.
async function fenced(bot, fence, fn) {
  const m = bot.pathfinder?.movements;
  if (!fence || !m?.exclusionAreasStep || !fence.contains(bot.entity.position)) return fn();
  const rule = block => !block?.position || fence.contains(block.position) ? 0 : 100;   // unloaded blocks have no position
  fence.rule = rule;
  m.exclusionAreasStep.push(rule);
  try { return await fn(); }
  finally { const i = m.exclusionAreasStep.indexOf(rule); if (i >= 0) m.exclusionAreasStep.splice(i, 1); fence.rule = null; }
}

// Would the pathfinder find a path to goal if the walking area didn't limit it? (A plan only;
// the bot doesn't move.) "yes" / "no" / null when it can't tell.
function pathWithoutFence(bot, fence, goal) {
  const m = bot.pathfinder?.movements, steps = m?.exclusionAreasStep;
  if (!fence?.rule || !steps || typeof bot.pathfinder.getPathTo !== "function") return null;
  const i = steps.indexOf(fence.rule); if (i < 0) return null;
  steps.splice(i, 1);
  try { const r = bot.pathfinder.getPathTo(m, goal, 3000); return r?.status === "success" ? "yes" : r?.status === "noPath" ? "no" : null; }
  catch { return null; }
  finally { steps.splice(i, 0, fence.rule); }
}

// One pathfinder walk for a fenced job (trading, librarian):
// - refuses a goal outside the walking area;
// - retries twice when something else stopped or replaced the path;
// - when the pathfinder finds no path (or gives up without getting there), walks back along
//   the route the bot came by (trail) and tries once more;
// - the error says where the bot is and whether the walking area is what blocks the way.
// opts: { ms, label, fence, trail, cancelled(), alive(), say(text, kind) }
const { walkLimit } = require("../walk-limit");
async function walk(bot, goal, { ms = 60000, label = "that spot", fence = null, trail = null, cancelled = () => false, alive = () => true, say = () => {}, check } = {}) {
  const spot = goalSpot(goal), at = p => `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}`;
  if (fence && spot && !fence.contains(spot)) throw new Error(`${label} at ${at(spot)} is outside the walking area (${fence.describe()}); not walking there`);
  const limit = walkLimit(bot, ms);
  const there = () => { try { const p = bot.entity.position.floored(); return !goal.isEnd || goal.isEnd(p) || goal.isEnd(p.offset(0, 1, 0)); } catch { return true; } };
  const once = async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        await limit.race(bot.pathfinder.goto(goal));
        return null;
      } catch (e) {
        if (cancelled() || attempt >= 3 || limit.left() <= 0 || !/stopped|goal was changed/i.test(e.message) || !alive()) return e;
        await new Promise(r => setTimeout(r, 1000));
      } finally { try { bot.pathfinder.setGoal(null); bot.clearControlStates(); } catch {} }
    }
  };
  let err = await once();
  if (there()) return;
  const noPath = !err || /no path|noPath/i.test(err.message);
  if (noPath && trail && spot && !cancelled() && alive() && limit.left() > 0) {
    const r = await trail.retrace(spot, { say, check, ms: Math.max(10000, limit.left()) });
    if (r.moved > 1) { err = await once(); if (there()) return; }
    else if (r.reason) say(`couldn't walk back the way it came: ${r.reason}`, "info");
  }
  if (err && !noPath) throw err;
  const why = noPath && fence ? pathWithoutFence(bot, fence, goal) : null;
  throw new Error(`${err ? err.message : "the pathfinder stopped short"} (bot at ${at(bot.entity.position)}${why === "yes" ? `; a path exists but it leaves the walking area ${fence.describe()}: raise "Walking area margin"` : why === "no" ? "; no path even outside the walking area" : ""})`);
}
// Where a pathfinder goal points (GoalNear, GoalGetToBlock, GoalBlock), or null.
const goalSpot = g => g && [g.x, g.y, g.z].every(Number.isFinite) ? { x: g.x, y: g.y, z: g.z } : null;
module.exports = { makeFence, jobFence, fenced, goalSpot, walk, pathWithoutFence };
