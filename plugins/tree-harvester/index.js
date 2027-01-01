// TorikBot Tree harvester: bots cut whole natural trees, forest after forest, and bring the wood
// home or sell it. For many different things at once, or a set number of logs for another job,
// Gathering is the one to use; this one only does trees, but does all of each.
const { Movements } = require("mineflayer-pathfinder");
const settings = require("./src/settings");
const { SPECIES } = require("./src/trees");
const { createRunner } = require("./src/runner");
const { ask } = require("./src/util");
let shutdown = async () => {};

module.exports = {
  name: "tree-harvester",
  description: "Cuts whole trees, forest after forest, and brings the wood home or sells it. Leaves buildings alone.",
  apiVersion: 1,
  init(ctx) {
    const store = settings.create(ctx.db), live = new Map(), runners = new Map(), paused = new Set(), claims = new Map(), fresh = new Set();
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {}; shared.jobs = shared.jobs || {};
    const info = id => ctx.bots.list().find(b => b.id === id), nameOf = id => info(id)?.name || `bot ${id}`;
    const online = id => info(id)?.state?.status === "online" && !!live.get(id)?.entity;
    const fail = (status, message) => Object.assign(new Error(message), { status });
    let closing = false;

    async function halt(id, why) { const r = runners.get(id); runners.delete(id); if (r) await r.stop(why); }
    function launch(id) {
      const bot = live.get(id); if (closing || !bot || runners.has(id) || paused.has(id) || !store.on(id)) return;
      const say = (text, kind) => ctx.bots.notify(id, `Tree harvester: ${text}`, kind);
      const kept = store.kept(id);
      const r = createRunner({ bot, id, store, claims, kept, keep: () => store.keep(id, kept), config: store.config, goals: ctx.bot.goals, Movements, shared: () => shared, online: () => online(id) && live.get(id) === bot,
        fresh: fresh.delete(id), say, log: (level, text) => ctx.log(level, `[${nameOf(id)}] Tree harvester: ${text}`),
        finish: message => { store.setOn(id, false); shared.jobDone?.(id, "tree-harvester"); ctx.bots.rolesChanged?.(); say(`finished: ${message}`, "info"); setImmediate(() => halt(id, "finished")); } });
      runners.set(id, r); r.start();
    }
    ctx.bots.onConnect((bot, { id }) => {
      live.set(id, bot);
      bot.once("end", () => { if (live.get(id) === bot) live.delete(id); if (runners.get(id)?.bot === bot) halt(id, "the bot left the server"); });
      // A bot that was paused for another job and lost its connection isn't held by that job any more;
      // the Controller holds it again if it still needs it.
      paused.delete(id);
      if (bot.entity?.position) launch(id);   // else the timer below starts it once it is in the game
    });

    const otherJob = id => {
      const c = shared.controller; if (c?.allows) return ask(() => c.allows(id, "tree-harvester"));
      for (const [name, j] of Object.entries(shared.jobs)) if (name !== "tree-harvester" && ask(() => j.has(id), false)) return `That bot is busy with ${j.label || name}. Stop that first.`;
      return null;
    };
    const job = shared.jobs["tree-harvester"] = {
      label: "Tree harvester", kind: "ongoing", has: id => store.on(id),
      pause: async id => { paused.add(id); await halt(id, "paused for another job"); },
      resume: id => { paused.delete(id); launch(id); },
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      dumpTrip: (id, reason) => runners.get(id)?.requestTrip(reason) || null,
      progress: id => { const r = runners.get(id)?.state; return r ? { n: r.logs + r.delivered + r.sold, doing: r.detail || r.status } : null; },
      // Building blocks for the way up to high logs stay with the bot.
      keep: item => ["dirt", "cobblestone", "cobbled_deepslate", "netherrack"].includes(item.name)
    };
    ctx.bots.addRole?.(b => store.on(b.id) ? "tree-harvester" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => store.on(to) ? "That bot cuts trees. Stop it first (Tree harvester page)." : null);

    function start(id) {
      if (!info(id)) throw fail(404, "No such bot");
      if (id === ctx.bots.storageBotId?.()) throw fail(409, "The storage bot can't cut trees. Use another bot.");
      ctx.bots.mainStorageOnly?.(id);
      if (store.on(id)) throw fail(409, "That bot already cuts trees");
      const other = otherJob(id); if (other) throw fail(409, other);
      store.setOn(id, true); fresh.add(id); ctx.bots.rolesChanged?.(); ctx.log("info", `[${nameOf(id)}] Tree harvester started`);
      if (ask(() => shared.controller?.hold?.(id, "tree-harvester"), false)) { paused.add(id); ctx.bots.notify(id, "Tree harvester: starts when the current request is done", "info"); }
      else launch(id);
    }
    async function stop(id) {
      if (!info(id)) throw fail(404, "No such bot");
      store.setOn(id, false); paused.delete(id); fresh.delete(id); ctx.bots.rolesChanged?.(); await halt(id, "stopped");
      ctx.log("info", `[${nameOf(id)}] Tree harvester stopped`);
    }
    const view = () => ({
      species: SPECIES, defaults: settings.DEFAULTS, settings: store.config(), refused: store.refused(),
      bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, status: b.state?.status || "offline", storageBot: b.id === ctx.bots.storageBotId?.(), running: store.on(b.id), paused: paused.has(b.id),
        otherJob: store.on(b.id) ? null : otherJob(b.id), work: runners.get(b.id)?.view() || null }))
    });
    const handle = fn => async (req, res) => { try { await fn(req); res.json(view()); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    ctx.http.get("/tree-harvester", handle(() => {}));
    ctx.http.put("/tree-harvester/settings", handle(req => store.update(req.body || {})));
    ctx.http.post("/tree-harvester/refused/clear", handle(() => store.clearRefused()));
    ctx.http.post("/tree-harvester/:id/start", handle(req => start(Number(req.params.id))));
    ctx.http.post("/tree-harvester/:id/stop", handle(req => stop(Number(req.params.id))));
    ctx.http.post("/tree-harvester/:id/home", handle(req => { if (!job.requestTrip(Number(req.params.id))) throw fail(409, "That bot isn't cutting trees right now"); }));
    ctx.schedule?.every?.(5000, () => { for (const b of ctx.bots.list()) if (store.on(b.id) && online(b.id)) launch(b.id); });
    shutdown = async () => { closing = true; await Promise.all([...runners.keys()].map(id => halt(id, "TorikBot is shutting down"))); if (shared.jobs["tree-harvester"] === job) delete shared.jobs["tree-harvester"]; };
  },
  shutdown: () => shutdown()
};
