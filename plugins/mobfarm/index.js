// TorikBot mob farm plugin. A bot stands at an AFK spot (a mob grinder) and Combat's
// Kill Aura kills what comes in range, for XP and drops. When the inventory is full it
// runs the sell command (default /sell all), then gets rid of what didn't sell at the spot
// (thrown in a direction or at a block, or put in a hopper/chest), or takes it home and
// dumps it with Drop inventory's home trip, and comes back.
// Uses Combat (Kill Aura) and Drop inventory (home trips) through TorikBotShared; no core change.
const store = require("./src/store");
const { createRunner } = require("./src/runner");
const items = require("./src/items");
let stopAll = () => {};

module.exports = {
  name: "mobfarm",
  description: "Mob farm: stand at an AFK spot, kill mobs with Combat's Kill Aura, sell when full, throw the rest away or dump it at home.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map(), runners = new Map();
    stopAll = () => { for (const r of runners.values()) r.stop(); runners.clear(); };
    const info = id => ctx.bots.list().find(b => b.id === id);
    const online = id => () => info(id)?.state?.status === "online" && !!live.get(id)?.entity;
    const fail = (status, msg) => Object.assign(new Error(msg), { status });

    // The controller (Auto bots) pauses the farm while the bot does a request, then resumes it.
    const paused = new Set();
    function startRunner(id) {
      runners.get(id)?.stop(); runners.delete(id);
      const bot = live.get(id);
      if (!bot || !s.running()[id] || paused.has(id)) return;
      const name = info(id)?.name || `bot ${id}`;
      const r = createRunner({ bot, id, config: () => s.config(id), online: online(id), goals: ctx.bot.goals,
        notify: (text, kind) => ctx.bots.notify(id, text, kind),
        log: (level, msg) => ctx.log(level, `[${name}] ${msg}`) });
      runners.set(id, r);
      r.start();
    }

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      bot.once("end", () => {
        if (live.get(b.id) !== bot) return;
        live.delete(b.id);
        runners.get(b.id)?.stop(); runners.delete(b.id);
      });
      if (s.running()[b.id]) startRunner(b.id);
    });

    // A job other plugins know about: Drop inventory shows it on bot lists, and its
    // "Send home & dump" and "Dump all bots" ask this runner to make the trip and come back.
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.jobs = shared.jobs || {};
    shared.jobs.mobfarm = {
      label: "Mob farm", kind: "ongoing",
      has: id => !!s.running()[id],
      pause: async id => { paused.add(id); const r = runners.get(id); if (r) { r.stop(); runners.delete(id); await new Promise(res => setTimeout(res, 1000)); } },
      resume: id => { paused.delete(id); if (s.running()[id]) startRunner(id); },   // it walks or teleports back to the AFK spot itself
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      dumpTrip: (id, reason) => { const r = runners.get(id); return r ? r.requestTrip(reason) : null; },
      keep: item => false   // tools, armour, food and Drop inventory's keep list already stay
    };
    shared.mobfarm = { isFarming: id => !!s.running()[id] };

    // Bots that farm get the "mobfarm" role: their card says Mob farm and their page gets a menu.
    ctx.bots.addRole?.(b => s.running()[b.id] ? "mobfarm" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.running()[to] ? "That bot is mob farming. Stop the mob farm on it first (Mob farm page)." : null);

    function setRunning(id, on) {
      const b = info(id);
      if (!b) throw fail(404, "No such bot");
      if (on) {
        if (id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't mob farm while it handles storage. Use another bot.");
        const other = s.otherJob(id);
        if (other) throw fail(409, other.includes(" ") && /[.]$/.test(other) ? other : `That bot is ${other}. Stop ${other} on it first.`);
        const why = store.missing(s.config(id));
        if (why) throw fail(400, why);
      }
      s.setRunning(id, on);
      ctx.bots.rolesChanged?.();
      ctx.log("info", `[${b.name}] Mob farm ${on ? "started" : "stopped"} from the dashboard`);
      if (on && shared.controller?.hold?.(id, "mobfarm")) { paused.add(id); ctx.bots.notify(id, "Mob farm: starts when the current request is done", "info"); }
      else if (on) { startRunner(id); ctx.bots.notify(id, "Mob farm started", "info"); }
      else { paused.delete(id); runners.get(id)?.stop(); runners.delete(id); ctx.bots.notify(id, "Mob farm stopped", "info"); }
    }

    const view = () => ({
      defaults: store.DEFAULTS,
      plugins: { combat: !!shared.combat?.setOverride, inventoryDrop: !!shared.homeDump?.run },
      bots: ctx.bots.list().map(b => {
        const bot = live.get(b.id), r = runners.get(b.id), c = s.config(b.id);
        return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline",
          running: !!s.running()[b.id], otherJob: s.otherJob(b.id), config: c, missing: store.missing(c),
          farm: r ? r.view() : null,
          position: bot?.entity ? (p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }))(bot.entity.position) : null,
          inventory: bot?.entity ? { stacks: bot.inventory.items().length, empty: bot.inventory.emptySlotCount?.() ?? null,
            leftovers: items.count(items.leftovers(bot, items.keeper(bot, c))) } : null };
      })
    });
    const handle = fn => (req, res) => { try { fn(req); res.json(view()); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const idOf = req => Number(req.params.id);
    ctx.http.get("/mobfarm", (req, res) => res.json(view()));
    ctx.http.put("/mobfarm/:id/config", handle(req => { const id = idOf(req); if (!info(id)) throw fail(404, "No such bot"); s.setConfig(id, req.body || {}); }));
    ctx.http.post("/mobfarm/:id/start", handle(req => setRunning(idOf(req), true)));
    ctx.http.post("/mobfarm/:id/stop", handle(req => setRunning(idOf(req), false)));
    // "AFK spot is where the bot is now" (the block its feet are in).
    ctx.http.post("/mobfarm/:id/spot-here", handle(req => {
      const bot = live.get(idOf(req));
      if (!bot?.entity) throw fail(409, "That bot isn't in game");
      const p = bot.entity.position;
      s.setConfig(idOf(req), { spot: { x: p.x, y: p.y + 0.01, z: p.z } });
    }));
    // "Discard block = the block the bot is looking at" (within 5 blocks).
    ctx.http.post("/mobfarm/:id/discard-here", handle(req => {
      const bot = live.get(idOf(req));
      if (!bot?.entity) throw fail(409, "That bot isn't in game");
      const b = bot.blockAtCursor?.(5);
      if (!b) throw fail(409, "The bot isn't looking at a block within 5 blocks. Turn it toward the hopper, chest or lava first (Bot Control), or type the spot.");
      s.setConfig(idOf(req), { discardSpot: b.position });
    }));
    // Do the full-inventory step now, or a home trip now (to test the setup).
    ctx.http.post("/mobfarm/:id/flush", handle(req => {
      const r = runners.get(idOf(req));
      if (!r) throw fail(409, "The mob farm isn't running on that bot");
      r.flush();
    }));
    ctx.http.post("/mobfarm/:id/home", handle(req => {
      const r = runners.get(idOf(req));
      if (!r) throw fail(409, "The mob farm isn't running on that bot");
      r.requestTrip("you asked it to");
    }));
  },
  shutdown() { stopAll(); }
};
