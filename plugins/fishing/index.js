// TorikBot fishing plugin. Two modes per bot:
//   auto - the bot fishes by itself: cast, wait for the bite, reel in, repeat.
//   afk  - Server AFK fishing: /warp afk, find water, cast once; the server's own
//          plugin fishes and sells. Recasts after reconnects, deaths, being moved,
//          or when the rod leaves the bot's hand.
// The chosen mode is saved, so fishing resumes on its own after a reconnect or restart.
const store = require("./src/store");
const { createRunner } = require("./src/runner");
let stopAll = () => {};

module.exports = {
  name: "fishing",
  description: "Auto fishing, and Server AFK fishing (warp, cast once, let the server fish).",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map();      // bot id -> mineflayer bot
    const runners = new Map();   // bot id -> runner for the current connection
    stopAll = () => { for (const r of runners.values()) r.stop(); runners.clear(); };
    const info = id => ctx.bots.list().find(b => b.id === id);
    const online = id => () => info(id)?.state?.status === "online" && !!live.get(id)?.entity;

    // The controller (Auto bots) pauses fishing while the bot does a request, then resumes it.
    const paused = new Set();
    function startRunner(id, opts = {}) {
      const bot = live.get(id), mode = s.modes()[id];
      runners.get(id)?.stop();
      runners.delete(id);
      if (!bot || !mode || paused.has(id)) return;
      const name = info(id)?.name || `bot ${id}`;
      const r = createRunner({ bot, id, mode, config: s.config, online: online(id), goals: ctx.bot.goals,
        notify: (text, kind) => ctx.bots.notify(id, text, kind),
        log: (level, msg) => ctx.log(level, `[${name}] ${msg}`) });
      runners.set(id, r);
      r.start(opts);
    }

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      bot.once("end", () => {
        if (live.get(b.id) !== bot) return;
        live.delete(b.id);
        runners.get(b.id)?.stop(); runners.delete(b.id);
      });
      if (s.modes()[b.id]) startRunner(b.id);   // it waits until the bot is in game
    });

    // The Drop inventory plugin's "Send home & dump" button asks the runner to make the trip.
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.fishing = {
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      // Same trip, but returns a promise that resolves when it's done (Dump all bots), or null.
      dumpTrip: (id, reason) => { const r = runners.get(id); return r ? r.requestTrip(reason) : null; }
    };
    // The shared job list, so other job plugins (mob farm, crafting, trading...) refuse a
    // fishing bot. Drop inventory still handles fishing trips through shared.fishing.
    shared.jobs = shared.jobs || {};
    shared.jobs.fishing = {
      label: "Fishing", kind: "ongoing", has: id => !!s.modes()[id],
      pause: async id => { paused.add(id); const r = runners.get(id); if (r) { r.stop(); runners.delete(id); await new Promise(res => setTimeout(res, 1000)); } },
      // back: where it was fishing; auto mode walks back there (up to 300 blocks) before looking for water.
      resume: (id, { back = null } = {}) => { paused.delete(id); if (s.modes()[id]) startRunner(id, { back }); },
      // In AFK mode the server's own plugin fishes; what it catches isn't seen here.
      progress: id => { const r = runners.get(id)?.state; return r ? { n: r.catches, fine: r.mode === "afk" && r.status === "afk", doing: r.detail || r.status } : null; }
    };
    // A job another plugin already gave this bot (Mob farm, Crafting, Emerald trading, ...).
    const jobElsewhere = (id, self) => {
      for (const [name, j] of Object.entries(shared.jobs || {})) {
        if (name === self) continue;
        try { if (j?.has?.(id)) return j.label || name; } catch {}
      }
      return null;
    };

    // Bots that fish get the "fishing" role: their card says Fishing and their page gets
    // a Fishing menu. (Needs TorikBot core with role support; older cores skip this.)
    ctx.bots.addRole?.(b => s.modes()[b.id] ? "fishing" : null);

    // Fishing and storage work would fight over the same bot.
    ctx.bots.addStorageBotVeto((from, to) => s.modes()[to] ? "That bot is fishing. Stop fishing on it first (Fishing page)." : null);

    function setMode(id, mode) {
      if (mode && !["auto", "afk"].includes(mode)) throw Object.assign(new Error("Unknown mode"), { status: 400 });
      if (!info(id)) throw Object.assign(new Error("No such bot"), { status: 404 });
      if (mode && id === ctx.bots.storageBotId()) throw Object.assign(new Error("The storage bot can't fish while it handles storage. Use another bot, or make a different bot the storage bot."), { status: 409 });
      const ctrl = shared.controller;
      if (ctrl && mode && !s.modes()[id]) { const why = ctrl.allows(id, "fishing"); if (why) throw Object.assign(new Error(why), { status: 409 }); }
      const other = mode && !s.modes()[id] && !ctrl ? jobElsewhere(id, "fishing") : null;
      if (other) throw Object.assign(new Error(`That bot already has the ${other} job. Stop it first.`), { status: 409 });
      s.setMode(id, mode || null);
      ctx.bots.rolesChanged?.();
      ctx.log("info", `[${info(id).name}] Fishing ${mode ? `started (${mode === "afk" ? "AFK" : "auto"})` : "stopped"} from the dashboard`);
      if (mode && shared.controller?.hold?.(id, "fishing")) { paused.add(id); ctx.bots.notify(id, "Fishing: starts when the current request is done", "info"); }
      else if (mode) startRunner(id);
      else { paused.delete(id); runners.get(id)?.stop(); runners.delete(id); ctx.bots.notify(id, "Fishing stopped", "info"); }
    }

    const view = () => ({
      config: s.config(), commonJunk: require("./src/junk").COMMON,
      bots: ctx.bots.list().map(b => {
        const r = runners.get(b.id), mode = s.modes()[b.id] || null;
        return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", mode,
          fishing: r ? { status: r.state.status, detail: r.state.detail, catches: r.state.catches, junkTossed: r.state.junkTossed } : null,
          hasRod: live.get(b.id)?.entity ? live.get(b.id).inventory.items().some(i => i.name === "fishing_rod") || live.get(b.id).heldItem?.name === "fishing_rod" : null };
      })
    });
    ctx.http.get("/fishing", (req, res) => res.json(view()));
    ctx.http.post("/fishing/:id", (req, res) => {
      try { setMode(Number(req.params.id), req.body?.mode || null); res.json(view()); }
      catch (e) { res.status(e.status || 500).json({ error: e.message }); }
    });
    ctx.http.put("/fishing-config", (req, res) => {
      try { s.setConfig(req.body || {}); res.json(view()); } catch (e) { res.status(400).json({ error: e.message }); }
    });
  },
  shutdown() { stopAll(); }
};
