// Runs real bots on one build in the test world, with a storage network that hands items out.
const path = require("node:path");
const CORE = process.env.TORIKBOT_CORE || path.resolve(__dirname, "../../../../core");
const lib = require(path.join(CORE, "src/shared")); lib.speed.useMode("exact"); globalThis.TorikBotLib = lib;
const { createProject } = require("../../src/project"), { createRunner } = require("../../src/runner"), { createSupplies } = require("../../src/supplies");
// stall: give up after so many ms without anything new (0: never)
async function runBuild(world, { bp, origin, bots, clear = true, stockOf = () => 100000, ms = 120000, stall = 0, temps = [], settings = {}, verbose = !!process.env.VERBOSE, home = null, track = null, opened = [], given = [], order = null, trails = null, until = () => false, chest = { x: 8, y: 65, z: 8 }, others = {}, toChest = null, before = null }) {
  const project = createProject({ id: 1, name: "Test", bp, origin, clear, temps, before, registry: world.registry });
  for (const [x, y, z] of opened) project.ours.add(x + origin.x, y + origin.y, z + origin.z);   // as index.js does for a room added later
  if (order) project.setOrder(order(project), bots.length);   // which room comes first, as index.js decides
  if (given.length) project.setGiven(given);   // as index.js does for finished rooms with villagers
  const conf = { ...require("../../src/store").DEFAULTS, wall: "cobbled_deepslate", walkMax: 200, returnCommand: "", returnWaitSeconds: 0, bringBots: true, homeCommand: "/home", ...settings };
  const taken = {}; const shared = globalThis.TorikBotShared = { storage: { stock: n => stockOf(n, taken[n] || 0), sources: (n) => [{ count: stockOf(n, taken[n] || 0), chest: { id: 1, ...chest } }], refresh: async () => {} }, ...others };
  const real = lib.trade.chests.takeFromNetwork; lib.trade.chests.takeFromNetwork = async (bot, o) => { if (toChest) await toChest(bot, o); const got = world.give(bot.username, o.item, Math.min(o.need, stockOf(o.item, taken[o.item] || 0))); taken[o.item] = (taken[o.item] || 0) + got; await new Promise(r => setTimeout(r, 100)); return { got, problems: [] }; };
  const tracker_ = require("../../src/tracker").createTracker({ project: () => project });
  const team = { carrying: new Map(), sites: new Map(), planning: new Set(), away: new Map(), tried: new Map(), holes: new Map(), paths: new Map(), tidy: new Map(), blind: { ok: 0, bad: 0 }, leftover: 0, size: () => bots.length, track: track ? { ...tracker_, ...Object.fromEntries(["begin", "end", "pause"].map(k => [k, (...a) => { track[k](...a); return tracker_[k](...a); }])) } : tracker_, ...(trails ? { trails } : {}) }, supplies = createSupplies({ registry: world.registry });
  let over = false;   // a bot said the build is over
  const runners = bots.map((bot, k) => createRunner({ bot, id: k + 1, name: bot.username, isBot: n => bots.some(b => b.username === n), project, settings: () => ({ storageNear: !home, ...conf }), team, supplies, goals: world.goals, onDone: () => { over = true; }, storageClose: () => !home, online: () => true, notify: t => verbose && console.log(bot.username, "!", t), log: (l, t) => verbose && console.log(bot.username, l, t) }));
  const t0 = Date.now(); let shown = 0, best = -1, low = Infinity, since = t0; runners.forEach(r => r.start());
  try {
    while (Date.now() - t0 < ms && !(given.length ? over : project.finished()) && !until(project)) {
      await new Promise(r => setTimeout(r, 100)); const n = project.progress().done, t = project.tempCount(); if (n > best || t < low) { if (n > best) { best = n; low = Infinity; } low = Math.min(low, t); since = Date.now(); } if (stall && Date.now() - since > stall) break;
      if (verbose && Date.now() - shown > 5000) { shown = Date.now(); const p = project.progress(); console.log(`${Math.round((shown - t0) / 1000)}s ${p.percent}% ${p.phase}, helpers ${p.helpers}`, runners.map(r => `${r.view().status}: ${r.view().detail}`).join(" | ")); if (p.percent > 99 && p.helpers < 10) console.log("   left", project.tempList().map(q => q.join(",")).join(" "), "bots", bots.map(b => { const e = b.entity.position; return [e.x, e.y, e.z].map(v => v.toFixed(2)).join(","); }).join(" | "), "claims", JSON.stringify([...team.tidy].map(([k, c]) => [k, c.id, c.until - Date.now()]))); }
    }
  }
  finally { runners.forEach(r => r.stop()); lib.trade.chests.takeFromNetwork = real; }
  // What the server itself has against the plan, once it has dealt with the last thing the bots did: the build counts as finished as soon as a bot has dug the last helper block.
  await new Promise(r => setTimeout(r, 300));
  const wrong = []; const { matches } = require("../../src/blueprint");
  for (const i of project.cells) { const p = project.pos(i), d = world.at(...p), w = project.want(i); if (!matches(d, w) && !project.fine.has(i) && !project.hidden.has(i)) wrong.push(`${p}: want ${w.name}${JSON.stringify(w.props)} got ${d.name}${JSON.stringify(d.props)}`); }
  return { project, team, wrong, took: Date.now() - t0, views: runners.map(r => r.view()), taken };
}
module.exports = { runBuild, lib };
