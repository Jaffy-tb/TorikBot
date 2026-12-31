// TorikBot librarian plugin. A job for a bot that isn't the storage bot: on a timer (or
// Run now) it gets emeralds and books (named chests, or the storage network via the
// storage bot so storage counts stay exact), buys the chosen enchanted books from
// librarians, and puts them in a chest named after the enchantment or the storage network.
const store = require("./src/store");
const { runCycle, scan } = require("./src/runner");
const { villagerProfession } = require("./src/professions");
const books = require("./src/books");
const home = require("./src/home");
const { spare } = require("./src/floors");
const { CONTAINERS } = require("./src/chests");
let stopAll = () => {}, stopWatch = () => {};
const fenceLib = () => require("./src/core-lib")("trade").fence;
// The route each bot walked (kept across runs), to walk back the same way when there's no path.
const trails = new WeakMap();
// Own copy of core's trail (src/trail.js): walks back the shortest stretch of the route.
const trailOf = bot => trails.get(bot) || trails.set(bot, require("./src/trail").makeTrail(bot)).get(bot);

module.exports = {
  name: "librarian",
  description: "Librarian trading: buys chosen enchanted books from librarians with emeralds and books, on a timer, and stores them.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map();     // bot id -> mineflayer bot, while connected
    const states = new Map();   // bot id -> { running, cancel, detail, startedAt }
    const enchantIds = new Map();  // bot id -> [{ id, name, max }] the server's enchantment registry, in order (SuperEnchants ones included)
    let lastScan = null;
    let serverEnchants = s.registry();   // the latest enchantment registry any bot received (kept across restarts)
    const st = id => states.get(id) || states.set(id, { running: false, cancel: false, detail: "", startedAt: null }).get(id);
    const info = id => ctx.bots.list().find(b => b.id === id);
    const nameOf = id => info(id)?.name || `bot ${id}`;
    const fail = (status, message) => Object.assign(new Error(message), { status });
    const combat = () => globalThis.TorikBotShared?.combat;
    stopAll = () => { for (const x of states.values()) x.cancel = true; };

    // Walk with the pathfinder inside the walking area (shared: core trade/fence.js walk):
    // retries a path something else stopped, walks back the way it came when there's no path.
    function walkFree(id, bot, goal, ms = 60000, label = "that spot", fence = null, trail = null, say = () => {}) {
      return fenceLib().walk(bot, goal, { ms, label, fence, trail, say, cancelled: () => st(id).cancel, alive: () => live.get(id) === bot });
    }

    // The box this bot's walks stay in (the owner, 2026-12-13: the trading bot walked out of the hall into the wild and died).
    function areaFor(bot, cfg) {
      const names = [cfg.emeraldChestName, cfg.bookChestName, s.dumpChestName(), ...cfg.wanted.map(w => w.name)];
      // The storage chests it takes emeralds and books from are inside the area too.
      const api = globalThis.TorikBotShared?.storage, fromStorage = [];
      if (api?.sources) for (const item of ["emerald", "book"]) { try { for (const r of api.sources(item, { plain: true })) fromStorage.push({ x: r.chest.x, y: r.chest.y, z: r.chest.z }); } catch {} }
      // Anchors, not extras: extras only count within 64 blocks of the hall, and storage
      // chests can be further away than that. The dumpchest too when storage is used.
      const usesStorage = [cfg.emeraldSource, cfg.bookSource, cfg.output].includes("storage");
      const dumpSpots = usesStorage ? s.chestsNamed(s.dumpChestName()).filter(p => p.pri === 0) : [];
      const area = fenceLib().jobFence(bot, { anchors: [cfg.hallSpot, cfg.emeraldChest, cfg.bookChest, ...fromStorage, ...dumpSpots], extra: names.flatMap(n => s.chestsNamed(n)), margin: cfg.fenceMargin, home: cfg.hallSpot ? { center: cfg.hallSpot, radius: cfg.searchRadius } : null });
      // The owner (2026-12-14): the route from the hall up to storage leaves the tight box (the bot
      // stopped at its west edge with "No path"). The hall and the storage chests get twice
      // the margin sideways, so the stairs/corridors between them fit.
      if (area.fence && cfg.fenceMargin > 0) area.fence.grow([cfg.hallSpot, ...fromStorage, ...dumpSpots], cfg.fenceMargin * 2);
      return area;
    }


    // The owner (2026-12-14): "outside its walking area ... thousands of blocks from the nearest set spot"
    // right after a (re)connect. The bot was still at 0,0,0: online, but the server hadn't sent
    // where it stands yet. Wait for a real position before checking the walking area.
    const placed = b => { const p = b?.entity?.position; return !!p && [p.x, p.y, p.z].every(Number.isFinite) && !(p.x === 0 && p.y === 0 && p.z === 0); };
    async function waitPlaced(b, ms = 20000) {
      const end = Date.now() + ms;
      while (!placed(b) && Date.now() < end) await new Promise(r => setTimeout(r, 250));
      return placed(b);
    }


    // The owner (2026-12-14): the bot was far outside its walking area, near the
    // world spawn (it died, or the server moved it). The home command, and the walking area is checked again after it.
    const where = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;
    const held = (id, bot) => home.heldBy(bot, id, combat());
    async function comeHome(id, bot, say, arrived) {
      const x = st(id), cmd = s.homeCommand(), from = where(bot.entity.position);
      const tried = await home.comeHome({ bot, x, command: cmd, arrived, say, held: () => held(id, bot), interrupted: () => x.cancel || live.get(id) !== bot,
        homeStill: (...a) => {
          say(`the bot is at ${from}, away from its walking area (did it die?); trying ${cmd}`, "alert");
          ctx.log("warn", `[${nameOf(id)}] Librarian: bot is at ${from}, outside its walking area; trying ${cmd}`);
          return require("./src/core-lib")("teleport").homeStill(...a);
        } });
      if (tried && bot.entity && arrived()) ctx.log("info", `[${nameOf(id)}] Librarian: the bot is back at ${where(bot.entity.position)}`);
      return tried;
    }

    // ---- Anvil rush (the owner, 2026-12-17) ----
    // While the Auto anvil runs and waits for books (its own orders, or the kits bots' anvil
    // jobs), the books it is missing are bought first, a rush run comes every
    // cfg.rushCycleSeconds (5 minutes after one that bought nothing), and the emeralds and
    // books stay with the bot between runs.
    function rushNeeds(cfg = s.config()) {
      if (!cfg.anvilRush) return [];
      let needs = []; try { needs = s.anvilNeeds(); } catch { return []; }
      const wanted = new Set(cfg.wanted.map(w => books.key(w.name)));
      needs = needs.filter(n => wanted.has(books.key(n.name)));
      // The owner (2026-12-17): "try not to let any chest drop below 10% full". An enchantment
      // whose chest was last seen under cfg.lowPercent gets the same rush.
      if (cfg.output !== "storage" && cfg.lowPercent > 0) {
        const fills = s.fills();
        for (const w of cfg.wanted) {
          const f = fills[books.key(w.name)];
          if (!f || !(f.slots > 0)) continue;
          const floor = Math.ceil(f.slots * cfg.lowPercent / 100);
          if (f.used < floor) needs.push({ name: w.name, level: w.minLevel, n: floor - f.used, low: true, who: `chest under ${cfg.lowPercent}% (${f.used}/${f.slots})` });
        }
      }
      return needs;
    }

    // Emeralds in storage (blocks count as 9) and on the bot; Infinity when storage can't say.
    function emeraldsNow(bot) {
      const api = globalThis.TorikBotShared?.storage;
      let have = Infinity;
      try { if (api?.stock) have = api.stock("emerald") + 9 * (api.stock("emerald_block") || 0); } catch {}
      return have + bot.inventory.items().filter(i => i.name === "emerald").reduce((n, i) => n + i.count, 0);
    }

    async function run(id, reason, { only = null } = {}) {
      const bot = live.get(id), x = st(id);
      if (!bot?.entity) throw fail(409, "That bot is not in the world right now");
      if (id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't do this while it handles storage. Use another bot.");
      ctx.bots.mainStorageOnly?.(id);
      if (x.running) throw fail(409, "That bot is already busy");
      const other = s.otherJob(id);
      if (other) throw fail(409, `That bot's job is ${other}. Stop it first.`);
      x.running = true; x.cancel = false; x.startedAt = Date.now(); x.detail = "starting";
      const cfg = s.config();
      const say = (text, kind = "info") => { x.detail = text; ctx.bots.notify(id, `Librarian: ${text}`, kind); };
      const check = () => {
        if (x.cancel) throw Object.assign(new Error("Stopped"), { name: "CancelledError" });
        if (live.get(id) !== bot || !bot.entity) throw new Error("Bot disconnected");
        // 2026-12-21: a bot died in the hall, respawned at /spawn and the run went on
        // from there (chests "not found" near spawn, a very long walk back). Stop.
        if (x.died) throw new Error("the bot died; this run stops (it goes home after respawning)");
        if (combat()?.isEscaping?.(id)) throw new Error("Combat & safety is escaping from a player");
      };
      // 1.4.37: in the server's waiting world (core rc.157) it is near 0, 0 and nothing is there.
      // 1.4.38: the same while Combat & safety has it (it ran from a mob and is on its way home).
      const free = async () => { try { await home.whenFree({ bot, held: () => bot.torikWaiting || held(id, bot), check, say }); } catch (e) { x.running = false; throw e; } };
      await free();
      if (!(await waitPlaced(bot))) {
        x.running = false;
        throw fail(409, "The server hasn't sent where the bot stands yet (it just joined). Try again in a moment.");
      }
      // 1.4.27 (2026-12-26: a bot had fallen well below the hall; the walk area
      // then grew down to take it in). Well below the hall but near it: go home first.
      const hs = cfg.hallSpot;
      const below = () => { const me = bot.entity.position; return !!hs && me.y < hs.y - 8 && Math.hypot(me.x - hs.x, me.z - hs.z) < 300; };
      const arrived = () => !below() && !areaFor(bot, cfg).outside;
      if (reason !== "scan" && below()) {
        ctx.log("warn", `[${nameOf(id)}] Librarian: the bot is at y ${Math.floor(bot.entity.position.y)}, well below the villager hall (y ${hs.y}); going home first`);
        await comeHome(id, bot, say, arrived); await free();
      }
      // Looked at again each time: Combat & safety may have brought it home meanwhile.
      while (reason !== "scan" && bot.entity && !x.cancel && areaFor(bot, cfg).outside && await comeHome(id, bot, say, arrived)) await free();
      if (!bot.entity || x.cancel) { x.running = false; check(); }
      const area = areaFor(bot, cfg);
      const fence = area.fence;
      const outside0 = area.outside && !cfg.hallSpot ? `${area.outside}. No villager hall spot is set: stand the bot among the librarians and press "Set hall spot here"` : area.outside;
      const outside = outside0 && `${outside0} (the bot is at ${where(bot.entity.position)})`;
      if (outside) {
        x.running = false;
        if (reason !== "scan") s.setLast(id, { ok: false, finished: Date.now(), message: `Not started: ${outside}` });
        if (reason !== "scan" && s.bots()[id]) s.setNext(id, Date.now() + 5 * 60000);   // try again in 5 minutes
        say(`not started: ${outside}`, "alert");
        // Once per stretch away (the owner: the same error 33 times); then quietly every 5 minutes.
        if (!x.awayLogged) ctx.log("error", `[${nameOf(id)}] Librarian not started: ${outside}`);
        x.awayLogged = true;
        throw fail(409, `Not started: ${outside}`);
      }
      const trail = trailOf(bot);
      if (fence) ctx.log("info", `[${nameOf(id)}] Librarian: walks stay inside ${fence.describe()}`);
      const common = { bot, cfg, goals: ctx.bot.goals, walk: (goal, label, ms) => walkFree(id, bot, goal, ms, label, fence, trail, say), fence, say, check, nameOf: books.enchantNamer(enchantIds.get(id) || serverEnchants), store: s };
      if (reason === "scan") {
        try { lastScan = { bot: nameOf(id), ...(await fenceLib().fenced(bot, fence, () => scan(common))) }; say(`looked at ${lastScan.librarians.length} librarians`); return lastScan; }
        catch (e) { say(e?.name === "CancelledError" ? "stopped" : `look failed: ${e.message}`, "alert"); return null; }
        finally { x.running = false; x.cancel = false; try { bot.pathfinder?.setGoal(null); } catch {} }
      }
      const rush = rushNeeds(cfg);
      // 1.4.30: the hard emerald floor (src/floors.js; off unless hardEmeraldFloor is set).
      {
        const api = globalThis.TorikBotShared?.storage;
        let have = Infinity;
        try { if (api?.stock) have = api.stock("emerald") + 9 * (api.stock("emerald_block") || 0); } catch {}
        const inHand = bot.inventory.items().filter(i => i.name === "emerald").reduce((n, i) => n + i.count, 0);
        const msg = require("./src/floors").hardFloor(cfg, have, inHand, reason);
        if (msg) {
          x.running = false;
          s.setLast(id, { ok: true, finished: Date.now(), message: msg });
          if (s.bots()[id] && reason === "timer") s.setNext(id, Date.now() + Math.max(5, cfg.cycleMinutes || 0) * 60000);
          say(msg.toLowerCase(), "info");
          if (!x.hardLogged) ctx.log("info", `[${nameOf(id)}] Librarian: ${msg}`);
          x.hardLogged = true;
          return null;
        }
        x.hardLogged = false;
        // 1.4.41: the emeralds kept for kits: with nothing kits wait for, such a run takes nothing out of storage.
        const total = emeraldsNow(bot), kitsWait = rush.some(n => n.who === "Kits" && n.waited !== false);
        if (!kitsWait && spare(cfg, total, false, reason) <= 0) {
          x.running = false; x.rushNext = Date.now() + 30000;
          const msg = `Waiting: ${total} emeralds, and what is under ${(Number(cfg.hardEmeraldFloor) || 0) + cfg.kitsEmeralds} is kept for kits, which need no books now`;
          s.setLast(id, { ok: true, finished: Date.now(), message: msg });
          if (s.bots()[id] && reason === "timer") s.setNext(id, Date.now() + Math.max(5, cfg.cycleMinutes || 0) * 60000);
          if (!x.keptLogged) { say(msg.toLowerCase(), "info"); ctx.log("info", `[${nameOf(id)}] Librarian: ${msg}`); }
          x.keptLogged = true;
          return null;
        }
        x.keptLogged = false;
      }
      // Emerald saver (2026-12-18: the librarian spent about 2,400 emeralds an hour, the stick
      // traders earn about 670, storage fell from 20,300 to 9,100 in 4 hours). With fewer than
      // emeraldFloor emeralds in storage, timer and restock runs only buy what is rushed (the
      // anvil or kits waits, or a chest under lowPercent); with nothing rushed they wait.
      const floor = Number(cfg.emeraldFloor) || 0;
      if (floor > 0 && (reason === "timer" || reason === "restock")) {
        const api = globalThis.TorikBotShared?.storage;
        let have = Infinity;
        try { if (api?.stock) have = api.stock("emerald") + 9 * (api.stock("emerald_block") || 0); } catch {}
        const inHand = bot.inventory.items().filter(i => i.name === "emerald").reduce((n, i) => n + i.count, 0);
        if (have + inHand < floor) {
          const keys = new Set(rush.map(n => books.key(n.name)));
          const left = only ? new Set([...only].filter(k => keys.has(k))) : keys;
          if (!left.size) {
            x.running = false;
            const msg = `Waiting: only ${have + inHand} emeralds (under the ${floor} floor), so only rushed books are bought and none are rushed now`;
            s.setLast(id, { ok: true, finished: Date.now(), message: msg });
            if (s.bots()[id] && reason === "timer") s.setNext(id, Date.now() + Math.max(5, cfg.cycleMinutes || 0) * 60000);
            say(msg.toLowerCase(), "info");
            if (!x.saverLogged) ctx.log("info", `[${nameOf(id)}] Librarian: ${msg}`);
            x.saverLogged = true;
            return null;
          }
          if (!x.saverLogged) ctx.log("info", `[${nameOf(id)}] Librarian: only ${have + inHand} emeralds (under ${floor}); buying only rushed books`);
          x.saverLogged = true;
          only = left;
        } else x.saverLogged = false;
      }
      say(`${reason}: buying ${only ? cfg.wanted.filter(w => only.has(books.key(w.name))).map(w => w.name).join(", ") : cfg.wanted.map(w => w.name).join(", ") || "(no books chosen)"} from librarians`);
      ctx.log("info", `[${nameOf(id)}] Librarian run started (${reason})${rush.length ? `; rush: ${rush.map(n => `${n.n || "some"} ${n.name}${n.level > 1 ? ` ${n.level}` : ""} (${n.who})`).join(", ")}` : ""}`);
      x.awayLogged = false; x.homeTried = 0;
      x.died = false;
      const onDeath = () => { x.died = true; };
      bot.on("death", onDeath);
      try {
        const r = await fenceLib().fenced(bot, fence, () => runCycle({ ...common, only, rush, needs: () => rushNeeds(), spare: forKits => spare(cfg, emeraldsNow(bot), forKits, reason), keepSupplies: rush.length > 0, storage: globalThis.TorikBotShared?.storage || null, crafting: globalThis.TorikBotShared?.crafting || null }));
        s.setLast(id, { ok: true, ...r });
        x.lastBought = r.bought;
        say(`done: ${r.message}`, r.problems.length ? "alert" : "info");
        ctx.log(r.problems.length ? "warn" : "info", `[${nameOf(id)}] Librarian: ${r.message}${r.problems.length ? ` (problems: ${r.problems.slice(0, 3).join("; ")})` : ""}`);
        return r;
      } catch (e) {
        const stopped = e?.name === "CancelledError";
        x.lastBought = 0;
        s.setLast(id, { ok: false, stopped, finished: Date.now(), message: stopped ? "Stopped from the dashboard" : e.message });
        say(stopped ? "stopped" : `failed: ${e.message}`, stopped ? "info" : "alert");
        // 1.4.30: out of books or emeralds is a shortage, not a fault, so it is no error report.
        ctx.log(stopped ? "info" : e.code === "NO_SUPPLIES" ? "warn" : "error", `[${nameOf(id)}] Librarian run ${stopped ? "stopped" : `failed: ${e.message}`}`);
        if (!stopped) throw e;
        return null;
      } finally {
        bot.removeListener("death", onDeath);
        x.running = false; x.cancel = false;
        try { bot.pathfinder?.setGoal(null); bot.clearControlStates?.(); } catch {}
        // The next rush run: soon after one that bought books, 5 minutes after one that didn't.
        x.rushNext = Date.now() + (x.lastBought > 0 ? (cfg.rushCycleSeconds ?? 60) * 1000 : 5 * 60000);
        // A restock or rush run (only some enchantments) leaves the regular timer as it was.
        if (s.bots()[id] && reason !== "restock" && reason !== "anvil rush") s.setNext(id, cfg.cycleMinutes > 0 ? Date.now() + cfg.cycleMinutes * 60000 : Infinity);
      }
    }

    // The timer: every 5 s, start a run on job bots whose next run is due.
    // ---- Restock in real time (the owner, 2026-12-15) ----
    // Any bot taking books out of an enchantment's chest keeps the numbers right and queues a
    // restock of that enchantment: the anvil bot says so through the controller ("book-taken",
    // which book and from where), and core reports every chest any bot opens and closes.
    const restock = new Map();   // enchantment key -> { name, at, count }
    function bookTaken(e) {
      const cfg = s.config();
      const w = cfg.wanted.find(w => books.key(w.name) === books.key(e?.enchant || ""));
      if (!w) return false;
      const k = books.key(w.name), prev = restock.get(k);
      // The owner (2026-12-17): the Protection chest looked very empty while the noted fill still
      // said 19/54 (kits' anvil took 16 books; its chest closes didn't update the fill). A take
      // reported by the anvil/kits (not from a chest close, which notes the real fill) lowers
      // the noted fill, so the 10% rush sees it.
      if (!e.fromClose && e.from?.kind !== "storage" && e.count > 0) {
        const f = s.fills()[k];
        if (f) s.setFill(w.name, { used: Math.max(0, f.used - e.count), slots: f.slots });
      }
      restock.set(k, { name: w.name, at: prev?.at || Date.now(), count: (prev?.count || 0) + (e.count || 0) });
      if (cfg.restockOnTake) ctx.log("info", `Librarian: ${e.by != null ? nameOf(Number(e.by)) : "a bot"} took ${e.count || "some"} ${w.name} book${e.count === 1 ? "" : "s"}${e.from?.kind === "storage" ? " from storage" : e.from?.x != null ? ` from ${e.from.x}, ${e.from.y}, ${e.from.z}` : ""}; restocking in ${cfg.restockDelaySeconds} s`);
      return true;
    }
    let heard = null;   // the controller we listen to
    function listenController() {
      const c = globalThis.TorikBotShared?.controller;
      if (!c?.listen || heard === c) return;
      heard = c; c.listen("book-taken", bookTaken);
    }
    // Every chest a bot closes: an enchantment chest's fill is noted; fewer books than when it
    // opened = books taken (by any bot but the librarian itself, which only puts books in).
    try {
      const watch = (ctx.lib || globalThis.TorikBotLib)?.containers;
      if (watch?.on) stopWatch = watch.on("closed", e => {
        const cfg = s.config();
        if (cfg.output === "storage" || !e.title) return;
        const w = cfg.wanted.find(w => books.key(w.name) === books.key(e.title));
        if (!w) return;
        s.setFill(w.name, { used: e.used, slots: e.slots });
        const n = list => (list || []).filter(i => i?.name === "enchanted_book").reduce((a, i) => a + (i.count || 1), 0);
        const taken = n(e.openedItems) - n(e.items);
        if (taken > 0) bookTaken({ enchant: w.name, count: taken, by: e.botId, fromClose: true, from: { kind: "chest", name: e.title, ...e.pos } });
      });
    } catch {}
    function restockDue(cfg) {
      if (!cfg.restockOnTake || !restock.size) return null;
      const first = Math.min(...[...restock.values()].map(r => r.at));
      return Date.now() - first >= (cfg.restockDelaySeconds ?? 60) * 1000 ? new Set(restock.keys()) : null;
    }

    ctx.schedule.every(5000, () => {
      const cfg = s.config();
      listenController();
      const due = restockDue(cfg);
      if (due) for (const key of Object.keys(s.bots())) {
        const id = Number(key), bot = live.get(id);
        if (!bot?.entity || !placed(bot) || st(id).running || info(id)?.state?.status !== "online") continue;
        if (combat()?.isFighting?.(id) || held(id, bot)) continue;
        const names = [...due].map(k => restock.get(k).name);
        for (const k of due) restock.delete(k);
        ctx.log("info", `[${nameOf(id)}] Librarian: restocking ${names.join(", ")} (books were taken)`);
        run(id, "restock", { only: due }).catch(() => {});
        return;
      }
      const rush = rushNeeds(cfg);
      if (rush.length) for (const key of Object.keys(s.bots())) {
        const id = Number(key), bot = live.get(id), x = st(id);
        if (!bot?.entity || !placed(bot) || x.running || info(id)?.state?.status !== "online") continue;
        if (Date.now() < (x.rushNext || 0)) continue;
        if (combat()?.isFighting?.(id) || held(id, bot)) continue;
        run(id, "anvil rush", { only: new Set(rush.map(n => books.key(n.name))) }).catch(() => {});
        return;
      }
      for (const [key, j] of Object.entries(s.bots())) {
        const id = Number(key), bot = live.get(id);
        if (!bot?.entity || !placed(bot) || st(id).running || info(id)?.state?.status !== "online") continue;
        if (cfg.cycleMinutes <= 0 && j.nextAt !== 0) continue;
        if (Date.now() < (j.nextAt || 0)) continue;
        if (combat()?.isFighting?.(id) || held(id, bot)) continue;
        run(id, j.nextAt ? "timer" : "job started").catch(() => {});
      }
    });

    function setJob(id, on) {
      if (!info(id)) throw fail(404, "No such bot");
      if (on) {
        if (id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't trade while it handles storage. Use another bot, or make a different bot the storage bot.");
        ctx.bots.mainStorageOnly?.(id);
        const other = s.otherJob(id);
        if (other) throw fail(409, `That bot's job is ${other}. Stop it first.`);
      }
      s.setBot(id, !!on);
      if (on) s.setNext(id, 0);              // first run right away
      else if (st(id).running) st(id).cancel = true;
      ctx.bots.rolesChanged?.();
      ctx.log("info", `[${nameOf(id)}] Librarian job ${on ? "started" : "stopped"} from the dashboard`);
      ctx.bots.notify(id, `Librarian job ${on ? "on: first run now, then every " + s.config().cycleMinutes + " minutes" : "off"}`, "info");
    }

    ctx.bots.addRole?.(b => s.bots()[b.id] ? "librarian" : null);
    ctx.bots.addStorageBotVeto((from, to) => s.bots()[to] ? "That bot has the Librarian job. Stop it first (Librarian page)." : null);
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.librarian = { isBusy: id => !!st(id).running, hasJob: id => !!s.bots()[id], bookTaken, restockQueue: () => [...restock.values()] };
    // Drop inventory's job registry: the bot shows "Librarian books" as its job, other job
    // plugins refuse it, and Send home / Dump all bots don't pull it away mid-run. Between
    // runs a dump keeps the emeralds and plain books it trades with.
    shared.jobs = shared.jobs || {};
    shared.jobs.librarian = {
      label: "Librarian books",
      has: id => !!s.bots()[id] || !!st(id).running,
      requestTrip: id => !!st(id).running,
      dumpTrip: id => st(id).running ? Promise.resolve({ ok: true, message: "in the middle of a librarian run; it stores its books itself" }) : null,
      keep: item => item.name === "emerald" || item.name === "book"
    };

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      if (s.bots()[b.id]) trailOf(bot);   // start remembering the route it walks
      // The server's enchantment registry (enchanted book offers name enchantments by index).
      // Custom ones (SuperEnchants) come with their display name and max level.
      books.watchRegistry(bot, list => {
        enchantIds.set(b.id, list);
        const custom = list.filter(e => !books.MAX[e.id]);
        if (JSON.stringify(list) === JSON.stringify(serverEnchants)) return;
        serverEnchants = list; s.setRegistry(list);
        if (custom.length) { ctx.log("info", `[${nameOf(b.id)}] Librarian: the server has ${custom.length} custom enchantments (${custom.slice(0, 12).map(e => e.name).join(", ")}${custom.length > 12 ? ", ..." : ""})`); }
      }, e => ctx.log("warn", `[${nameOf(b.id)}] Librarian: couldn't read the server's enchantment list: ${e.message}`));
      bot.once("end", () => { if (live.get(b.id) === bot) { live.delete(b.id); if (st(b.id).running) st(b.id).cancel = true; } });
    });

    // Names for the wanted list: the server's enchantments (SuperEnchants included), the
    // ones seen on librarians' books, and the vanilla ones librarians sell.
    function enchantList() {
      const out = new Map();
      const add = (name, max, custom) => { const k = books.key(name); if (!k) return; const o = out.get(k); out.set(k, { name: o?.name || name, max: Math.max(max || 1, o?.max || 1), custom: !!(custom || o?.custom) }); };
      for (const e of serverEnchants || []) add(e.name, e.max, !books.MAX[e.id]);
      for (const e of Object.values(s.seen())) add(e.name, e.max, false);
      for (const id of books.ALL) add(books.displayName(id), books.MAX[id], false);
      return [...out.values()].sort((a, b) => (b.custom - a.custom) || a.name.localeCompare(b.name));
    }
    // Books of each wanted enchantment the storage index holds (any level at or above the minimum).
    function storageCounts() {
      const cfg = s.config(), out = {};
      if (cfg.output !== "storage") return out;
      const namer = books.enchantNamer(serverEnchants), names = cfg.wanted.map(w => w.name);
      for (const row of s.storedBooks()) for (const e of books.storedEnchants(row, namer, names)) {
        const w = cfg.wanted.find(w => books.key(w.name) === books.key(e.name));
        if (w && e.level >= w.minLevel) out[books.key(w.name)] = (out[books.key(w.name)] || 0) + row.count;
      }
      return out;
    }
    const view = () => {
      const jobs = s.bots(), last = s.lastRuns(), rush = rushNeeds();
      return {
        anvilRush: rush,
        config: s.config(), enchantments: enchantList(), fills: s.fills(), inStorage: storageCounts(), dumpChestName: s.dumpChestName(),
        craftingPlugin: !!globalThis.TorikBotShared?.crafting?.request,
        storagePlugin: !!globalThis.TorikBotShared?.storage, lastScan,
        bots: ctx.bots.list().map(b => {
          const bot = live.get(b.id), x = st(b.id), j = jobs[b.id];
          return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", inWorld: !!bot?.entity,
            job: !!j, otherJob: s.otherJob(b.id), running: x.running, detail: x.detail, startedAt: x.startedAt,
            nextAt: j && Number.isFinite(j.nextAt) ? j.nextAt : null, rushAt: j && rush.length ? Math.max(Date.now(), x.rushNext || 0) : null, last: last[b.id] || null,
            carrying: bot?.entity ? bot.inventory.items().filter(i => ["emerald", "book", "enchanted_book"].includes(i.name)).reduce((m, i) => (m[i.name] = (m[i.name] || 0) + i.count, m), {}) : null };
        })
      };
    };
    const send = fn => (req, res) => { try { res.json({ ...(fn(req) || {}), ...view() }); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
    ctx.http.get("/librarian", (req, res) => res.json(view()));
    ctx.http.put("/librarian/config", send(req => { s.setConfig(req.body || {}); }));
    ctx.http.post("/librarian/:id/job", send(req => { setJob(Number(req.params.id), !!req.body?.on); }));
    ctx.http.post("/librarian/:id/run", send(req => {
      const id = Number(req.params.id);
      if (!live.get(id)?.entity) throw fail(409, "That bot is not in the world right now");
      if (st(id).running) throw fail(409, "That bot is already busy");
      run(id, "Run now").catch(() => {});
      return { message: "Librarian run started" };
    }));
    ctx.http.post("/librarian/:id/scan", send(req => {
      const id = Number(req.params.id);
      if (!live.get(id)?.entity) throw fail(409, "That bot is not in the world right now");
      if (st(id).running) throw fail(409, "That bot is busy");
      run(id, "scan").catch(() => {});
      return { message: "Looking at the librarians' books" };
    }));
    // The villager hall = where this bot stands now (the owner: tp it into the hall, press the button).
    ctx.http.post("/librarian/:id/hall", send(req => {
      const bot = live.get(Number(req.params.id));
      if (!bot?.entity) throw fail(409, "That bot is not in the world right now");
      const p = bot.entity.position.floored();
      s.setConfig({ hallSpot: { x: p.x, y: p.y, z: p.z } });
      const n = require("./src/core-lib")("trade").villagers.findVillagers(bot, { center: bot.entity.position, radius: s.config().searchRadius }).length;
      return { message: `Villager hall spot set to ${p.x} ${p.y} ${p.z} (${n} villager${n === 1 ? "" : "s"} within ${s.config().searchRadius} blocks)` };
    }));
    ctx.http.post("/librarian/:id/stop", send(req => {
      const id = Number(req.params.id);
      if (!st(id).running) throw fail(409, "That bot isn't running a librarian job right now");
      st(id).cancel = true; try { live.get(id)?.pathfinder?.setGoal(null); } catch {}
      return { message: "Stopping" };
    }));
    // Where the bot is, the containers around it and the villagers it can see: helpers for
    // filling in supply chests, the emerald chest and the hall spot.
    ctx.http.get("/librarian/:id/nearby", (req, res) => {
      const bot = live.get(Number(req.params.id));
      if (!bot?.entity) return res.status(409).json({ error: "That bot isn't in game" });
      const me = bot.entity.position, p = me.floored();
      const ids = CONTAINERS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(v => v != null);
      const containers = ids.length ? bot.findBlocks({ matching: ids, maxDistance: 8, count: 40 }).map(q => ({ x: q.x, y: q.y, z: q.z, block: bot.blockAt(q)?.name, distance: Math.round(q.distanceTo(me) * 10) / 10 })).sort((a, b) => a.distance - b.distance) : [];
      // Vanilla villagers by type, plus RealisticVillagers' fake-player villagers (type hidden).
      const vill = require("./src/core-lib")("trade").villagers.findVillagers(bot, { center: me, radius: 48 })
        .map(v => ({ profession: v.kind === "realistic" ? "RealisticVillagers (type hidden)" : v.profession || "unknown" }));
      const counts = vill.reduce((m, v) => (m[v.profession] = (m[v.profession] || 0) + 1, m), {});
      res.json({ position: { x: p.x, y: p.y, z: p.z }, containers, villagers: counts });
    });
  },
  shutdown() { stopAll(); stopWatch(); }
};
