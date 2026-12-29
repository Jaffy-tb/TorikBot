// Runs real bots on one build in the test world, with a storage network that hands items out.
const path = require("node:path");
const CORE = process.env.TORIKBOT_CORE || path.resolve(__dirname, "../../../../core");
const lib = require(path.join(CORE, "src/shared")); lib.speed.useMode("exact"); globalThis.TorikBotLib = lib;
const { createProject } = require("../../src/project"), { createRunner } = require("../../src/runner"), { createSupplies } = require("../../src/supplies");
async function runBuild(world, { bp, origin, bots, clear = true, stockOf = () => 100000, ms = 120000, temps = [], settings = {}, verbose = !!process.env.VERBOSE, home = null, chest = { x: 8, y: 65, z: 8 }, others = {} }) {
  const project = createProject({ id: 1, name: "Test", bp, origin, clear, temps, registry: world.registry });
  const conf = { ...require("../../src/store").DEFAULTS, wall: "cobbled_deepslate", walkMax: 200, returnCommand: "", returnWaitSeconds: 0, bringBots: true, homeCommand: "/home", ...settings };
  const taken = {}; const shared = globalThis.TorikBotShared = { storage: { stock: n => stockOf(n, taken[n] || 0), sources: (n) => [{ count: stockOf(n, taken[n] || 0), chest: { id: 1, ...chest } }], refresh: async () => {} }, ...others };
  const real = lib.trade.chests.takeFromNetwork; lib.trade.chests.takeFromNetwork = async (bot, o) => { const got = world.give(bot.username, o.item, Math.min(o.need, stockOf(o.item, taken[o.item] || 0))); taken[o.item] = (taken[o.item] || 0) + got; await new Promise(r => setTimeout(r, 100)); return { got, problems: [] }; };
  const team = { carrying: new Map(), sites: new Map(), planning: new Set(), away: new Map(), tried: new Map(), holes: new Map(), paths: new Map(), tidy: new Map(), blind: { ok: 0, bad: 0 }, leftover: 0, size: () => bots.length }, supplies = createSupplies({ registry: world.registry });
  const runners = bots.map((bot, k) => createRunner({ bot, id: k + 1, name: bot.username, project, settings: () => ({ storageNear: !home, ...conf }), team, supplies, goals: world.goals, storageClose: () => !home, online: () => true, notify: t => verbose && console.log(bot.username, "!", t), log: (l, t) => verbose && console.log(bot.username, l, t) }));
  const t0 = Date.now(); let shown = 0; runners.forEach(r => r.start());
  try {
    while (Date.now() - t0 < ms && !project.finished()) {
      await new Promise(r => setTimeout(r, 100));
      if (verbose && Date.now() - shown > 5000) { shown = Date.now(); const p = project.progress(); console.log(`${Math.round((shown - t0) / 1000)}s ${p.percent}% ${p.phase}, helpers ${p.helpers}`, runners.map(r => `${r.view().status}: ${r.view().detail}`).join(" | ")); }
    }
  }
  finally { runners.forEach(r => r.stop()); lib.trade.chests.takeFromNetwork = real; }
  // What the server itself has against the plan.
  const wrong = []; const { matches } = require("../../src/blueprint");
  for (const i of project.cells) { const p = project.pos(i), d = world.at(...p), w = project.want(i); if (!matches(d, w) && !project.fine.has(i) && !project.hidden.has(i)) wrong.push(`${p}: want ${w.name}${JSON.stringify(w.props)} got ${d.name}${JSON.stringify(d.props)}`); }
  return { project, team, wrong, took: Date.now() - t0, views: runners.map(r => r.view()), taken };
}
module.exports = { runBuild, lib };
