// TorikBot auto eat plugin (Utility -> Auto eat). Every bot eats by itself unless it is
// switched off on its Bot Control page. One set of rules for all bots, taken from the
// gathering and storage bots: plain food only, the most filling first, risky food last,
// golden apples only when health is low. Out of food and hungry, a bot goes and gets food
// (Food chests, the storage network, or home) and then carries on with its job:
//   - Gathering makes its own home trip (it dumps too) and takes food through this plugin;
//   - fishing / mob farm (jobs that can pause) are paused, through the controller's lease
//     when the controller plugin is on, and resumed afterwards;
//   - crafting / smelting / trading / librarian mid-run are left alone; they call
//     shared.autoeat.safePoint(bot) between steps, which tops food up close by;
//   - the storage bot keeps eating between storage tasks (storage plugin), with these rules.
// Shared: globalThis.TorikBotShared.autoeat. No core change.
const store = require("./src/store");
const food = require("./src/food");
const { createEater } = require("./src/eater");
const { createRestock } = require("./src/restock");
const { createCook } = require("./src/cook");
const { createKitchen } = require("./src/kitchen");
const lib = require("./src/core-lib");
const HOME_BLOCKS = 250;
const ASKS_MS = 3 * 60000;   // a job that called safePoint this recently feeds its bot between its steps
let stopAll = () => {};

module.exports = {
  name: "autoeat",
  description: "Auto eat for every bot: eats allowed food when hungry, and fetches more (Food chest, storage network or home) when it runs out, then goes back to its job.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map(), eaters = new Map(), ids = new WeakMap();
    stopAll = () => { for (const e of eaters.values()) e.stop(); eaters.clear(); };
    const shared = () => globalThis.TorikBotShared || {};
    const info = id => ctx.bots.list().find(b => b.id === id);
    const nameOf = id => info(id)?.name || `bot ${id}`;
    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const restocker = createRestock({ db: ctx.db, shared, goals: ctx.bot?.goals, log: (lvl, t) => ctx.log(lvl, `[autoeat] ${t}`) });
    const cooker = createCook({ goals: ctx.bot?.goals, log: (lvl, t) => ctx.log(lvl, `[autoeat] ${t}`), taken: () => shared().smelting ? s.read("smelting_furnaces") || [] : [] });
    const kitchen = createKitchen({ config: s.config, shared, read: s.read, write: s.write, foods: () => food.allowedSet(s.config(), [...live.values()].find(b => b?.registry?.foodsByName)), log: (lvl, t) => ctx.log(lvl, `[autoeat] ${t}`) });
    ctx.schedule?.every?.(60000, () => kitchen.check());
    // Food from the chests. When there is only raw food, or the bot has nothing else, it is cooked at a furnace close by.
    // One trip at a time for each bot (1.5.8): Auto eat's own and one a job asks for (safePoint) sent it two
    // ways at once, and neither got there. Whoever comes second waits for the first one's food. Not the one
    // that holds the bot right now (Combat & safety): the other trip stands still until that is done.
    const trips = new Map();
    const holds = bot => { try { return !!bot.torikHold && !!bot.torikHoldMine?.(); } catch { return false; } };
    async function underWay(bot, check = () => {}) {
      const p = trips.get(bot)?.at(-1); if (!p || holds(bot)) return null;
      let done = null; p.then(r => { done = { ...r, joined: true }; }, e => { done = { took: 0, joined: true, message: e.message }; });
      for (;;) { await new Promise(r => setTimeout(r, 50)); if (done) return done; check(); }
    }
    async function getFood(bot, cfg, o) {
      const other = await underWay(bot, o.check); if (other) return other;
      const p = fetchFood(bot, cfg, o), all = trips.get(bot) || []; all.push(p); trips.set(bot, all);
      try { return await p; } finally { all.splice(all.indexOf(p), 1); if (!all.length && trips.get(bot) === all) trips.delete(bot); }
    }
    async function fetchFood(bot, cfg, o) {
      const r = await restocker.restock(bot, cfg, o);
      if (o.cook === false || food.count(bot, cfg) > 0 || !food.rawCount(bot, cfg)) return r;
      const c = await cooker.cook(bot, cfg, { say: o.say, check: o.check, skip: o.skip });
      return c.cooked ? { ...r, took: (r.took || 0) + c.cooked, cooked: c.cooked, have: food.count(bot, cfg), message: c.message } : { ...r, message: `${r.message}; ${c.message}` };
    }
    // Storage bots (the storage bot and its helpers, core rc.65) eat between their storage tasks
    // (storage plugin, with these rules), never in the middle of a transfer.
    const storageBotHere = id => (ctx.bots.isStorageBot ? ctx.bots.isStorageBot(id) : id === ctx.bots.storageBotId()) && !!shared().storage;
    const say = id => (text, kind = "info") => ctx.bots.notify(id, `Auto eat: ${text}`, kind);
    const checkFor = (id, bot) => () => {
      if (live.get(id) !== bot || !bot.entity) throw Object.assign(new Error("the bot left the world"), { cancelled: true });
      if (!s.enabled(id)) throw Object.assign(new Error("auto eat was switched off"), { cancelled: true });
    };
    const within = (p, ms) => { let t; return Promise.race([Promise.resolve(p), new Promise(res => { t = setTimeout(res, ms); })]).finally(() => clearTimeout(t)); };

    // The jobs other plugins say this bot has.
    function jobsOf(id) {
      const out = [];
      for (const [name, j] of Object.entries(shared().jobs || {})) { try { if (j?.has?.(id)) out.push({ name, j, label: j.label || name }); } catch {} }
      return out;
    }
    // Out of food: get some, pausing the job around it. Returns { took, message } or
    // { delegated } (the job makes its own trip) or { deferred } (busy; try later).
    const asked = new WeakMap();   // bot -> when its job last called safePoint
    async function foodTrip(id, bot, reason) {
      const sh = shared(), ctrl = sh.controller, mine = jobsOf(id), tell = say(id);
      for (const { j, label } of mine) {
        if (typeof j.foodTrip !== "function") continue;
        let ok = false; try { ok = !!j.foodTrip(id, reason); } catch {}
        if (ok) { tell(`${reason}: ${label} goes home for food, then back to work`); return { delegated: label, message: `${label} makes the home trip` }; }
      }
      if (bot.torikAlone?.() && !bot.torikStorage?.()) return { deferred: true, message: "it's on its own, so no chest has food for it" };
      // A job that can't pause, in the middle of a run: it tops food up between steps itself
      // (shared.autoeat.safePoint). busy(id) says "mid-run"; without it, dumpTrip(id) answering
      // means busy. 1.3.0 (an anvil bot starved): Auto anvil's dumpTrip answered whenever the
      // job was switched on, idle or not, so the trip was put off forever.
      let busyWith = null;
      for (const { j, label } of mine) {
        if (j.pause) continue;
        let busy = false;
        try { busy = typeof j.busy === "function" ? !!j.busy(id) : typeof j.dumpTrip === "function" && !!j.dumpTrip(id, "auto eat"); } catch {}
        if (busy) { busyWith = label; break; }
      }
      if (!busyWith && ctrl?.busy?.(id)) busyWith = "a Controller request";
      if (busyWith) {
        // Starving and the job hasn't topped it up: take food close by at a quiet moment
        // (no window open, not walking), without leaving for /home.
        const cfg = s.config(), dying = food.dying(bot), check = checkFor(id, bot);
        if (bot.food <= cfg.starveAt || dying) {
          const other = await underWay(bot, check); if (other) return other;
          // 1.5.8: Combat & safety can make the job wait meanwhile. Else a job that asks for food between its
          // steps gets it there: a trip next to a job that goes on walking leads nowhere.
          const hold = typeof sh.combat?.holdFor === "function";
          if (!hold && Date.now() - (asked.get(bot) || 0) < ASKS_MS) return { deferred: true, message: `busy with ${busyWith}; gets food between its steps` };
          if (!await quietMoment(bot, dying && hold ? 5000 : 30000) && !(dying && hold)) return { deferred: true, message: `busy with ${busyWith}, never quiet long enough to get food` };
          const r = hold ? await sh.combat.holdFor(id, () => starving(id, bot, cfg, busyWith, tell, () => { check(); if (!holds(bot)) throw Object.assign(new Error("something more urgent took over"), { cancelled: true }); })) : await starving(id, bot, cfg, busyWith, tell, check);
          return r || { deferred: true, message: `busy with ${busyWith}, and Combat & safety has the bot` };
        }
        return { deferred: true, message: `busy with ${busyWith}; gets food between steps or when it's done` };
      }
      let lease = null, pausedByMe = null;
      const back = bot.entity?.position?.clone?.() || null;
      try {
        if (typeof ctrl?.acquire === "function") lease = await ctrl.acquire(id, "autoeat", { reason: "getting food", dump: false });
        if (!ctrl?.pausedJob?.(id)) {
          const og = mine.find(x => typeof x.j.pause === "function" && typeof x.j.resume === "function");
          if (og) { tell(`pausing ${og.label} to get food`); try { await within(og.j.pause(id), 30000); pausedByMe = og; } catch (e) { ctx.log("warn", `[autoeat] ${nameOf(id)}: pausing ${og.label} failed: ${e.message}`); } }
        }
        tell(`${reason}; getting food`);
        return await getFood(bot, s.config(), { travel: true, say: tell, check: checkFor(id, bot) });
      } finally {
        lease?.release?.();
        if (pausedByMe) { try { if (pausedByMe.j.has(id)) { tell(`back to ${pausedByMe.label}`); pausedByMe.j.resume(id, { back }); } } catch (e) { ctx.log("warn", `[autoeat] resuming ${pausedByMe.label} failed: ${e.message}`); } }
      }
    }

    // The trip of a bot that starves in the middle of a job.
    async function starving(id, bot, cfg, busyWith, tell, check) {
      const o = { say: tell, check, cook: false }, ate = async r => { await eaters.get(id)?.eatToFull(); return r; };
      tell(`starving (food ${bot.food}/20) while busy with ${busyWith}; taking food close by`, "alert");
      const r = await getFood(bot, cfg, { ...o, travel: false });
      if (r.took || r.raw) return ate(r);
      // 2026-12-21: a trading bot got down to health 1, food 0 in the villager hall: the
      // trade run kept it busy and no food chest was in reach from there. Starving for real
      // (food 2 or less, or health 6 or less): /home for food anyway; a job run is worth
      // less than the bot.
      if (!food.dying(bot)) return { deferred: true, message: `busy with ${busyWith}; nothing close by (${r.message})` };
      tell(`starving (food ${bot.food}/20, health ${Math.round(bot.health ?? 20)}/20) and no food close by; going home for food even though it's busy with ${busyWith}`, "alert");
      const t = await getFood(bot, cfg, { ...o, travel: true });
      return t.took || t.raw ? ate(t) : { deferred: true, message: `busy with ${busyWith}; no food close by or at home (${t.message})` };
    }

    // No window open, nothing in use, not walking or digging, for 2 s in a row (up to maxMs).
    async function quietMoment(bot, maxMs) {
      const end = Date.now() + maxMs; let calm = 0;
      while (Date.now() < end && bot.entity) {
        const busy = bot.currentWindow || bot.usingHeldItem || bot.targetDigBlock || bot.pathfinder?.isMoving?.() || bot.pathfinder?.goal;
        calm = busy ? 0 : calm + 1;
        if (calm >= 4) return true;
        await new Promise(r => setTimeout(r, 500));
      }
      return false;
    }
    // A bot that gathers, near home. Combat & safety knows where that is, and how near; without it,
    // core's home spot and the same 250 blocks.
    function restsHere(id, bot) {
      const sh = shared();
      try {
        if (!sh.jobs?.gathering?.has?.(id) && !sh.gathering?.onRequest?.(id)) return false;
        if (sh.combat?.isResting) return !!sh.combat.isResting(id);
        const home = lib("home"), p = bot.entity?.position;
        if (!p || home.ownHome(bot)) return false;   // a build out in the wild isn't a base with chests
        const h = home.homeOf(bot);
        return !!h && !/nether|end/.test(String(bot.game?.dimension)) && Math.hypot(p.x - h.x, p.z - h.z) <= HOME_BLOCKS;
      } catch { return false; }
    }
    function startEater(id, bot) {
      eaters.get(id)?.stop();
      const e = createEater({ bot, config: s.config, enabled: () => s.enabled(id),
        trip: reason => foodTrip(id, bot, reason),
        seize: async fn => { const c = shared().combat; return typeof c?.holdFor === "function" ? c.holdFor(id, fn) : null; },
        skip: () => storageBotHere(id) ? "the storage bot eats between its storage tasks (storage plugin, with these rules)" : null,
        atRest: () => restsHere(id, bot),
        notify: (text, kind) => ctx.bots.notify(id, text, kind),
        log: (lvl, t) => ctx.log(lvl, `[${nameOf(id)}] ${t}`) });
      eaters.set(id, e);
      e.start();
    }
    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot); ids.set(bot, b.id);
      startEater(b.id, bot);
      bot.once("end", () => { if (live.get(b.id) !== bot) return; live.delete(b.id); eaters.get(b.id)?.stop(); eaters.delete(b.id); });
    });

    // Whether a storage bot has ready food in its bag or in a chest it may take food from. Asked for every item it looks at, so kept for a while.
    const ready = new Map();
    function readyFor(id, bot, cfg) {
      const c = ready.get(id); if (c && Date.now() < c.until) return c.yes;
      let yes = false; try { yes = !!bot && (food.count(bot, cfg) > 0 || restocker.readyNear(bot, cfg)); } catch {}
      ready.set(id, { yes, until: Date.now() + 30000 }); return yes;
    }

    // ---- Shared API (other plugins look it up when they need it) ----
    const idOf = bot => ids.get(bot);
    const eaterOf = bot => { const id = idOf(bot); return id == null ? null : eaters.get(id); };
    const sh = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    sh.autoeat = {
      version: 1,
      config: () => s.config(),
      enabled: id => s.enabled(id),
      // For a bot sent somewhere on its own, where nobody would look after it: true when it was off.
      switchOn: (id, why) => { if (s.enabled(id)) return false; s.setEnabled(id, true); ctx.log("info", `Auto eat switched on for bot ${id}${why ? `: ${why}` : ""}`); return true; },
      // Eat one item now (gathering's emergency and heal). null = nothing to eat or switched off.
      eatNow: async (bot, opts = {}) => { const e = eaterOf(bot); if (!e) return null; return e.eatNow(opts); },
      pickFood: (bot, opts = {}) => food.pick(bot, s.config(), opts),
      isFood: (bot, item) => food.allowed(bot, item, s.config()),
      outOfFood: bot => { const e = eaterOf(bot); return !!e && s.enabled(idOf(bot)) && e.outOfFood(); },
      isEating: id => !!eaters.get(id)?.isEating(),
      foodCount: bot => food.supply(bot, s.config()),
      // Food slots a job keeps when it empties the bot's inventory.
      keepSlots: bot => food.keepSlots(bot, s.config()),
      // Top food up to "food to carry" where the bot is (gathering's home trip). No /home.
      // Cooks the raw food the bot carries at free furnaces or smokers close by, and takes it back:
      // { cooked, left, message }. skip: furnaces to leave alone, [[x,y,z], ...] or a function that gives such a list.
      // For a job to call when it stands still with no window open. Only check()'s own errors are thrown.
      cook: async (bot, { say: talk, check, skip, range, max } = {}) => {
        const id = idOf(bot);
        if (id == null || !s.enabled(id)) return { cooked: 0, left: 0, message: "auto eat is off for this bot" };
        return cooker.cook(bot, s.config(), { say: talk || say(id), check: check || checkFor(id, bot), skip, range, max });
      },
      // Furnaces bots cook their food in right now, [[x,y,z], ...]: for whoever wants to smelt something there.
      ovens: () => cooker.using(),
      isRaw: name => food.isRaw(name, s.config()),
      rawCount: bot => food.rawCount(bot, s.config()),
      restock: async (bot, { say: talk, travel = false, check, skip } = {}) => {
        const id = idOf(bot);
        if (id == null || !s.enabled(id)) return { took: 0, message: "auto eat is off for this bot" };
        return getFood(bot, s.config(), { travel, say: talk || say(id), check: check || checkFor(id, bot), skip });
      },
      // For jobs that can't pause (crafting, smelting...): call between steps, with no window
      // open. Eats if hungry; out of food -> takes food from chests close by (no /home, no dump).
      // travel: true = may /home for food when nothing is close by (the job says it's fine to leave).
      safePoint: async (bot, { say: talk, travel = false } = {}) => {
        const id = idOf(bot), e = eaterOf(bot);
        if (id == null || !e || !s.enabled(id) || storageBotHere(id) || bot.currentWindow) return { ok: true };
        const cfg = s.config(), tell = talk || say(id); asked.set(bot, Date.now());
        // Auto eat's own trip is under way: the job waits here until the bot is back from it.
        try { await underWay(bot, checkFor(id, bot)); } catch { return { ok: true }; }
        if (food.count(bot, cfg) === 0 && cfg.carry > 0) {
          // Close to starving it may also go /home for food: the job is worth less than the bot.
          try { const r = await getFood(bot, cfg, { travel: travel || food.dying(bot), say: tell, check: checkFor(id, bot) }); if (r.took) tell(r.message); else if (food.wants(bot, cfg)) tell(`out of food: ${r.message}`, "alert"); }
          catch (err) { if (!err.cancelled) tell(`couldn't get food: ${err.message}`, "alert"); }
        }
        if (food.wants(bot, cfg)) await e.eatToFull();
        return { ok: true, food: bot.food };
      },
      // The storage plugin's auto-eat settings for its bot, from these rules.
      storageSettings: (id = ctx.bots.storageBotId()) => {
        const cfg = s.config(), bot = live.get(id), set = food.allowedSet(cfg, bot);
        // Raw food too, as long as there is something ready to eat. With nothing else it still eats that, rather
        // than to stop working.
        const raw = n => food.isRaw(n, cfg) && readyFor(id, bot, cfg);
        const exclusions = food.allFoods(bot).filter(n => !set.has(n) || food.GOLDEN.has(n) || raw(n));
        // raw: what a Food chest gets only when there is nothing ready to eat.
        return { enabled: s.enabled(id), threshold: cfg.eatAt, exclusions, raw: food.allFoods(bot).filter(n => food.isRaw(n, cfg)), useStorage: !!cfg.useStorage, carry: Math.max(1, Math.min(cfg.carry || 16, 64)) };
      }
    };

    // ---- Page ----
    // What the storage network option can use right now: allowed food the storage index knows.
    function storageSummary(bot) {
      if (!shared().storage?.sources) return { available: false };
      let rows = []; try { rows = restocker.storageFood(bot || { registry: null }, s.config()); } catch {}
      const items = rows.reduce((n, r) => n + r.count, 0), chests = new Set(rows.map(r => r.chest.id)).size;
      const byName = {}; for (const r of rows) byName[r.name] = (byName[r.name] || 0) + r.count;
      return { available: true, items, chests, top: Object.entries(byName).sort((a, b) => b[1] - a[1]).slice(0, 5) };
    }
    const view = () => {
      const anyBot = [...live.values()].find(b => b?.registry?.foodsByName);
      const foods = food.allFoods(anyBot);
      return {
        config: s.config(), foods, defaultFoods: food.defaultSet(foods), risky: [...food.RISKY], raw: Object.keys(food.COOKED), golden: [...food.GOLDEN],
        storage: storageSummary(anyBot),
        bots: ctx.bots.list().map(b => {
          const e = eaters.get(b.id);
          return { id: b.id, name: b.name, status: b.state?.status || "offline", enabled: s.enabled(b.id), storageBot: b.id === ctx.bots.storageBotId(),
            jobs: jobsOf(b.id).map(x => x.label), eater: e ? e.view() : null };
        })
      };
    };
    const handle = fn => async (req, res) => { try { const r = await fn(req); res.json(r === undefined ? view() : r); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const num = req => { const id = Number(req.params.id); if (!info(id)) throw fail(404, "No such bot"); return id; };
    ctx.http.get("/autoeat", (req, res) => res.json(view()));
    ctx.http.put("/autoeat/config", handle(req => { s.setConfig(req.body || {}); }));
    ctx.http.get("/autoeat/:id", handle(req => { const id = num(req); return { id, enabled: s.enabled(id), eater: eaters.get(id)?.view() || null, storageBot: id === ctx.bots.storageBotId() }; }));
    ctx.http.post("/autoeat/:id/enabled", handle(req => {
      const id = num(req), on = !!req.body?.on;
      s.setEnabled(id, on);
      ctx.bots.notify(id, `Auto eat ${on ? "switched on" : "switched off"}`, "info");
      return { id, enabled: s.enabled(id) };
    }));
    // "Get food now": the same trip as running out, with the same job pausing.
    ctx.http.post("/autoeat/:id/refill", handle(req => {
      const id = num(req), bot = live.get(id), e = eaters.get(id);
      if (!bot?.entity || !e) throw fail(409, "That bot isn't in the world right now");
      if (!s.enabled(id)) throw fail(409, "Auto eat is off for this bot. Switch it on first");
      if (storageBotHere(id)) throw fail(409, "The storage bot gets its food from Food chests between storage tasks");
      if (e.isTripping()) throw fail(409, "It's already getting food");
      e.runTrip("you asked it to get food").catch(() => {});
      return { message: "Getting food…" };
    }));
    ctx.status.add?.(() => ({ autoeat: { eating: [...eaters].filter(([, e]) => e.isEating()).map(([id]) => id) } }));
  },
  shutdown() { stopAll(); }
};
