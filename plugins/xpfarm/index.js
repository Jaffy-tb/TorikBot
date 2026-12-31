// TorikBot XP farm plugin (armadillo + Potion of Infestation farm). The bot stands in the
// kill area, presses the button that makes a dispenser splash the armadillos with Potion of
// Infestation, and Combat's Kill Aura kills ONLY the silverfish that come out (never the
// armadillos, players or villagers; no sword sweeps). The XP orbs fly to the bot.
// Uses Combat 1.6.0 (Kill Aura override with auraOnly/auraNoSweep) and core rc.43 (shared spot keeper).
const store = require("./src/store");
const { createRunner } = require("./src/runner");
const lib = require("./src/core-lib");
const { buttonOn } = require("./src/button");
let stopAll = () => {};

module.exports = {
  name: "xpfarm",
  description: "XP farm: an armadillo + Infestation farm (press the button, kill only the silverfish) or a mob grinder (stand and kill the chosen mobs); the XP flies to the bot.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map(), runners = new Map();
    const borrowed = new Map();   // id -> { runner, owner, level, finish(err) }: another job farming XP with this bot (farmTo)
    stopAll = () => { for (const r of runners.values()) r.stop(); runners.clear(); for (const b of [...borrowed.values()]) b.finish(new Error("TorikBot is stopping")); };
    const info = id => ctx.bots.list().find(b => b.id === id);
    const online = id => () => info(id)?.state?.status === "online" && !!live.get(id)?.entity;
    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const paused = new Set();

    function startRunner(id) {
      runners.get(id)?.stop(); runners.delete(id);
      if (borrowed.has(id)) return;   // another job is farming with this bot; resume() runs again after it
      const bot = live.get(id);
      if (!bot || !s.running()[id] || paused.has(id)) return;
      const name = info(id)?.name || `bot ${id}`;
      const r = createRunner({ bot, id, db: ctx.db, config: () => s.config(id), online: online(id), goals: ctx.bot.goals,
        walk: lib("hands").walker(bot),
        onStop: why => { s.setRunning(id, false); runners.get(id)?.stop(); runners.delete(id); ctx.bots.rolesChanged?.(); ctx.bots.notify(id, `XP farm stopped: ${why}`, "info"); },
        notify: (text, kind) => ctx.bots.notify(id, text, kind),
        log: (level, msg) => ctx.log(level, `[${name}] ${msg}`) });
      runners.set(id, r);
      r.start();
    }

    ctx.bots.onConnect((bot, b) => {
      if (live.has(b.id) && live.get(b.id) !== bot) borrowed.get(b.id)?.finish(new Error("the bot left the game"));   // 1.5.12: replaced before its "end" came (a changed VPN), on a core older than rc.174
      live.set(b.id, bot);
      lib("trade").books.watchRegistry(bot, list => { bot.torikEnchants = list; });   // the server's enchantment names (src/boost.js)
      bot.once("end", () => {
        if (live.get(b.id) !== bot) return;
        live.delete(b.id);
        runners.get(b.id)?.stop(); runners.delete(b.id);
        borrowed.get(b.id)?.finish(new Error("the bot left the game"));
      });
      if (s.running()[b.id]) startRunner(b.id);
    });

    // A job the other plugins know about (one job per bot, the controller's Strict/Auto,
    // Drop inventory's Send home & dump / Dump all bots, Auto eat's food trips).
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.jobs = shared.jobs || {};
    shared.jobs.xpfarm = {
      label: "XP farm", kind: "ongoing",
      has: id => !!s.running()[id],
      pause: async id => { paused.add(id); const r = runners.get(id); if (r) { r.stop(); runners.delete(id); await new Promise(res => setTimeout(res, 1000)); } },
      resume: id => { paused.delete(id); if (s.running()[id]) startRunner(id); },   // walks or teleports back to the stand spot itself
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      dumpTrip: (id, reason) => { const r = runners.get(id); return r ? r.requestTrip(reason) : null; },
      keep: () => false   // silverfish drop nothing; tools, armour and food stay anyway
    };
    // Farm XP for another job (the anvil plugin): this bot's XP farm settings, until it reaches
    // `level`. Its own XP farm job must be paused or off meanwhile (the caller pauses it).
    // Returns { done: Promise (resolves at the level, rejects when stopped), stop() }.
    const spotKey = id => { const c = s.config(id), p = c.spot; return p ? `${c.type}:${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : `bot:${id}`; };
    function farmTo(id, level, { owner = "another job" } = {}) {
      const bot = live.get(id);
      if (!bot?.entity) throw new Error("that bot isn't in game");
      const why = store.missing(s.config(id));
      if (why) throw new Error(`the XP farm isn't set up for this bot: ${why}`);
      if (runners.has(id)) throw new Error("the XP farm job is running on this bot; pause it first");
      borrowed.get(id)?.finish(new Error(`replaced by ${owner}`));
      const name = info(id)?.name || `bot ${id}`;
      let finish;
      const done = new Promise((resolve, reject) => {
        finish = err => {
          const b = borrowed.get(id); if (!b || b.finish !== finish) return;
          borrowed.delete(id); b.runner.stop();
          if (err) reject(err); else resolve({ level: bot.experience?.level });
        };
      });
      const r = createRunner({ bot, id, db: ctx.db, config: () => ({ ...s.config(id), stopAtLevel: level }), online: online(id), goals: ctx.bot.goals,
        walk: lib("hands").walker(bot),
        onStop: why => finish(/^reached XP level/.test(why) ? null : new Error(why)),
        notify: (text, kind) => ctx.bots.notify(id, `${text} (for ${owner})`, kind),
        log: (lvl, msg) => ctx.log(lvl, `[${name}] ${msg} (for ${owner})`) });
      const entry = { runner: r, owner, level, finish, waitingFor: null, started: false };
      borrowed.set(id, entry);
      // One bot at a time at a stand spot (the owner: kits bots and the Auto anvil's bot must not fight
      // over the mobs and the XP); bots with their own stand spot farm at the same time.
      const key = spotKey(id);
      // 1.3.4: while it waits, it doesn't wait ON the stand spot. XP orbs fly to the nearest
      // player within ~8 blocks: the kits bot (level 52) waited there and took every orb while
      // a bot farmed for 20 minutes at level 0. It walks to the storage drop-off chest.
      let steppedAway = false;
      const stepAway = async () => {
        steppedAway = true;
        const sp = s.config(id).spot; if (!sp || !bot.entity) return;
        { const p = bot.entity.position; if (Math.hypot(p.x - sp.x, p.y - sp.y, p.z - sp.z) > 12) return; }
        let to = null; try { to = globalThis.TorikBotShared?.storage?.dropoffChest?.(bot) || null; } catch {}
        if (!to || Math.hypot(to.x - sp.x, to.y - sp.y, to.z - sp.z) < 16) return;
        ctx.log("info", `[${name}] XP farm: stepping away from the stand spot while another bot farms there (XP orbs go to the nearest player) (for ${owner})`);
        try { await lib("hands").walker(bot)(new ctx.bot.goals.GoalNear(to.x, to.y, to.z, 3), "the drop-off chest, away from the XP farm", 60000); } catch {}
      };
      const go = () => {
        if (borrowed.get(id) !== entry) return;
        const other = [...borrowed].find(([oid, b]) => oid !== id && b.started && spotKey(oid) === key);
        if (other) {
          const n = info(other[0])?.name || `bot ${other[0]}`;
          if (entry.waitingFor !== n) ctx.log("info", `[${name}] XP farm: waiting for ${n} to finish at the stand spot (for ${owner})`);
          entry.waitingFor = n;
          if (!steppedAway) { stepAway().finally(() => setTimeout(go, 2000)); return; }
          setTimeout(go, 2000); return;
        }
        entry.waitingFor = null; entry.started = true;
        ctx.log("info", `[${name}] XP farm: farming to level ${level} for ${owner} (now ${bot.experience?.level ?? "?"})`);
        r.start();
      };
      go();
      return { done, stop: () => finish(new Error("stopped")), waitingFor: () => entry.waitingFor };
    }
    // adopt(fromId, toId): a bot joining a job that uses the XP farm takes fromId's farm settings
    // when it has none of its own (kits helper bots).
    shared.xpfarm = { isFarming: id => !!s.running()[id] || borrowed.has(id), ready: id => store.missing(s.config(id)), farmTo,
      adopt: (fromId, toId) => { const ok = s.adopt(fromId, toId); if (ok) ctx.log("info", `XP farm: ${info(toId)?.name || `bot ${toId}`} took ${info(fromId)?.name || `bot ${fromId}`}'s XP farm settings`); return ok; } };

    ctx.bots.addRole?.(b => s.running()[b.id] ? "xpfarm" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.running()[to] ? "That bot is XP farming. Stop the XP farm on it first (XP farm page)." : null);

    function setRunning(id, on) {
      const b = info(id);
      if (!b) throw fail(404, "No such bot");
      if (on) {
        if (id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't XP farm while it handles storage. Use another bot.");
        ctx.bots.mainStorageOnly?.(id);
        const other = s.otherJob(id);
        if (other) throw fail(409, /[.]$/.test(other) ? other : `That bot is busy with ${other}. Stop ${other} on it first.`);
        const why = store.missing(s.config(id));
        if (why) throw fail(400, why);
      }
      s.setRunning(id, on);
      ctx.bots.rolesChanged?.();
      ctx.log("info", `[${b.name}] XP farm ${on ? "started" : "stopped"} from the dashboard`);
      if (on && shared.controller?.hold?.(id, "xpfarm")) { paused.add(id); ctx.bots.notify(id, "XP farm: starts when the current request is done", "info"); }
      else if (on) { startRunner(id); ctx.bots.notify(id, "XP farm started", "info"); }
      else { paused.delete(id); runners.get(id)?.stop(); runners.delete(id); ctx.bots.notify(id, "XP farm stopped", "info"); }
    }

    const view = () => ({
      defaults: store.DEFAULTS,
      plugins: { combat: !!shared.combat?.setOverride },
      bots: ctx.bots.list().map(b => {
        const bot = live.get(b.id), r = runners.get(b.id), c = s.config(b.id);
        return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline",
          running: !!s.running()[b.id], otherJob: s.running()[b.id] ? null : s.otherJob(b.id), config: c, configs: s.configs(b.id), missing: store.missing(c),
          farm: r ? r.view() : borrowed.get(b.id) ? { ...borrowed.get(b.id).runner.view(), forJob: borrowed.get(b.id).owner, toLevel: borrowed.get(b.id).level } : null,
          xp: bot?.experience ? { level: bot.experience.level } : null,
          position: bot?.entity ? (p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }))(bot.entity.position) : null };
      })
    });
    const handle = fn => (req, res) => { try { fn(req); res.json(view()); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const idOf = req => Number(req.params.id);
    const botOf = req => { const bot = live.get(idOf(req)); if (!bot?.entity) throw fail(409, "That bot isn't in game"); return bot; };
    ctx.http.get("/xpfarm", (req, res) => res.json(view()));
    ctx.http.put("/xpfarm/:id/config", handle(req => { if (!info(idOf(req))) throw fail(404, "No such bot"); s.setConfig(idOf(req), req.body || {}); }));
    ctx.http.post("/xpfarm/:id/start", handle(req => setRunning(idOf(req), true)));
    ctx.http.post("/xpfarm/:id/stop", handle(req => setRunning(idOf(req), false)));
    ctx.http.post("/xpfarm/:id/spot-here", handle(req => {
      const p = botOf(req).entity.position;
      s.setConfig(idOf(req), { type: req.body?.type, spot: { x: p.x, y: p.y + 0.01, z: p.z } });
    }));
    ctx.http.post("/xpfarm/:id/press-spot-here", handle(req => {
      const p = botOf(req).entity.position;
      s.setConfig(idOf(req), { type: "infestation", pressSpot: { x: p.x, y: p.y + 0.01, z: p.z } });
    }));
    // "Button = the block the bot is looking at" (within reach).
    ctx.http.post("/xpfarm/:id/button-here", handle(req => {
      const bot = botOf(req), hit = bot.blockAtCursor?.(5);
      if (!hit) throw fail(409, "The bot isn't looking at a block within 5 blocks. Turn it toward the button first (Bot Control), or type the spot.");
      const b = buttonOn(bot, hit);
      if (!b) throw fail(409, `The bot is looking at ${hit.name} at ${hit.position.x} ${hit.position.y} ${hit.position.z} and there's no button or lever on it. Type the button's x y z instead.`);
      s.setConfig(idOf(req), { type: "infestation", button: b.position });
    }));
    // Pick the farm type (infestation | grinder); a running farm switches over at once.
    ctx.http.post("/xpfarm/:id/type", handle(req => {
      if (!info(idOf(req))) throw fail(404, "No such bot");
      s.setConfig(idOf(req), { type: req.body?.type });
      ctx.log("info", `[${info(idOf(req)).name}] XP farm type: ${req.body?.type}`);
    }));
    // One sword upgrade (src/boost.js) without starting the job: farms to level 30 in turn with the
    // other bots at the stand spot, puts the books on, then stops.
    ctx.http.post("/xpfarm/:id/sword", handle(req => {
      const id = idOf(req); if (!info(id)) throw fail(404, "No such bot");
      if (borrowed.has(id)) throw fail(409, `That bot is farming for ${borrowed.get(id).owner} right now`);
      let run; try { run = farmTo(id, 30, { owner: "its sword" }); } catch (e) { throw fail(409, e.message); }
      run.done.catch(e => ctx.log("warn", `[${info(id)?.name}] XP farm: upgrading the sword stopped: ${e.message}`));
    }));
    ctx.http.post("/xpfarm/:id/trash", handle(req => {
      const r = runners.get(idOf(req));
      if (!r) throw fail(409, "The XP farm isn't running on that bot");
      if (s.config(idOf(req)).type !== "grinder") throw fail(409, "Trashing drops is for the mob grinder");
      r.trashNow();
    }));
    ctx.http.post("/xpfarm/:id/press", handle(req => {
      if (s.config(idOf(req)).type === "grinder") throw fail(409, "The mob grinder has no button to press");
      const r = runners.get(idOf(req));
      if (!r) throw fail(409, "The XP farm isn't running on that bot");
      r.pressNow();
    }));
  },
  shutdown() { stopAll(); }
};
