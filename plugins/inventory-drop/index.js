// TorikBot inventory-drop plugin.
// Empties a bot's inventory into a chest within 10 blocks or, if there is none, onto
// the ground next to a trusted player (list from the Trusted players plugin).
// Triggers: the Drop button on the Drop inventory page, or a trusted player
// whispering the command (default "!drop") to the bot.
const settingsStore = require("./src/settings");
const { dropInventory, keepMatcher } = require("./src/dropper");
const { homeDump, dumpNear, named, yourChests, knownTargets } = require("./src/trip");
const TOOL = /(_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots)$|^(shears|flint_and_steel|bow|crossbow|trident|mace|shield|elytra|totem_of_undying|fishing_rod|turtle_helmet|brush)$/;
// The same list as keep-list patterns (for the Drop inventory button on bots that aren't the storage bot).
const TOOL_PATTERNS = ["*_pickaxe", "*_axe", "*_shovel", "*_hoe", "*_sword", "*_helmet", "*_chestplate", "*_leggings", "*_boots",
  "shears", "flint_and_steel", "bow", "crossbow", "trident", "mace", "shield", "elytra", "totem_of_undying", "fishing_rod", "brush"];
const routes = require("./src/routes");
const { onWhisper } = require("./src/whisper");
const { takeOff } = require("./src/takeoff");

module.exports = {
  name: "inventory-drop",
  description: "Empties a bot's inventory into a nearby chest, or next to a trusted player.",
  apiVersion: 1,
  init(ctx) {
    const s = settingsStore.create(ctx.db);
    const live = new Map();     // bot id -> mineflayer bot, while connected
    const running = new Map();  // bot id -> description of the drop in progress
    const goals = ctx.bot.goals;
    // A bot that may glide on long trips (core rc.192) keeps its elytra and rockets.
    const flies = (id, item) => { try { return !!globalThis.TorikBotShared?.elytra?.keeps?.(id, item); } catch { return false; } };
    // Jobs from other plugins that registered in TorikBotShared.jobs (Mob farm, ...):
    // { label, has(id), dumpTrip(id, reason) -> promise|null, requestTrip(id) -> bool, keep?(item) }.
    const extraJobs = () => Object.entries(globalThis.TorikBotShared?.jobs || {});
    // A bot can hold several jobs (controller plugin, Auto bots): its ongoing job (fishing,
    // gathering, mob farm...) is the one that makes home trips, so it comes before on-demand
    // jobs like crafting and smelting.
    const extraJob = id => {
      let onDemand = null;
      for (const [name, j] of extraJobs()) {
        try { if (!j.has(id)) continue; } catch { continue; }
        if (j.kind === "on-demand" || name === "crafting" || name === "smelting") { onDemand = onDemand || name; continue; }
        return name;
      }
      return onDemand;
    };
    // The controller is driving the bot for a request (crafting, a gathering request...).
    const controllerBusy = id => { try { return !!globalThis.TorikBotShared?.controller?.busy?.(id); } catch { return false; } };
    const jobOf = id => s.job(id, ctx.bots.storageBotId()) || extraJob(id);
    const jobLabels = () => ({ storage: "Storage", fishing: "Fishing", gathering: "Gathering", ...Object.fromEntries(extraJobs().map(([n, j]) => [n, j.label || n])) });
    const nameOf = id => ctx.bots.list().find(b => b.id === id)?.name || `bot ${id}`;

    // A bot of a storage of its own (core rc.121) puts things into that one's Drop-Off chests.
    const storages = () => globalThis.TorikBotShared?.storages, inOwn = id => storages()?.idOf(id) != null, idOf = bot => storages()?.idOfBot(bot) ?? null;
    const sorts = id => id === ctx.bots.storageBotId() || (inOwn(id) && !!ctx.bots.isStorageBot?.(id));

    const near = p => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => s.isStorageChest({ x: p.x + dx, y: p.y, z: p.z + dz }));

    // The shared walk: retries a path something else stopped, and its time limit stands still
    // while Combat & safety holds the bot (core rc.76).
    const walkFree = (bot, goal, ms = 30000) => require("./src/core-lib")("hands").walker(bot)(goal, "", ms);

    async function run(id, bot, { mode, player, storage }) {
      const cfg = s.configOf(id);
      const info = ctx.bots.list().find(b => b.id === id);
      const name = info?.name || `bot ${id}`;
      running.set(id, mode);
      try {
        const result = await dropInventory(bot, {
          mode, player, radius: cfg.radius, keepFood: cfg.keepFood, keep: storage ? cfg.keepItems : [...cfg.keepItems, ...TOOL_PATTERNS, ...(flies(id, { name: "firework_rocket" }) ? ["firework_rocket"] : [])], goals,
          isTrusted: s.isTrusted, relaxedHand: !storage,
          // Not the storage bot: only the named dump chest (e.g. the storage bot's "dumpchest"),
          // walking to it if it's within 128 blocks.
          dumpChest: !storage && (named(cfg) || yourChests() || inOwn(id)) ? async () => {
            const keepFoodNames = bot.registry?.foodsByName || {}, kept = keepMatcher(cfg.keepItems);
            const r = await dumpNear(bot, { cfg, search: 128, goals, dropoffs: () => s.dropoffs(id), namedChests: s.namedChests, remember: s.remember,
              keep: i => (cfg.keepFood && !!keepFoodNames[i.name]) || kept(i.name) || TOOL.test(i.name) || flies(id, i),   // tools, weapons, armour always stay (the owner)
              walk: (goal, description, ms) => walkFree(bot, goal, ms),
              check: () => { if (live.get(id) !== bot) throw new Error("Bot disconnected"); } });
            return { stored: r.stored, where: named(cfg) ? `"${named(cfg)}"` : inOwn(id) ? "the Drop-Off chest" : "your chest" };
          } : null,
          skipChest: p => storage && cfg.skipStorageChests && near(p),
          walk: (goal, description) => storage ? ctx.navigation.navigate(bot, goal, { attempts: 2, description }) : walkFree(bot, goal),
          check: storage ? () => ctx.cancellation.check() : () => { if (live.get(id) !== bot) throw new Error("Bot disconnected"); }
        });
        ctx.bots.notify(id, `Inventory drop: ${result.message}`, result.left ? "alert" : "info");
        ctx.log("info", `[${name}] Inventory drop: ${result.message}`);
        return result;
      } catch (e) {
        ctx.bots.notify(id, `Inventory drop failed: ${e.message}`, "alert");
        ctx.log("warn", `[${name}] Inventory drop failed: ${e.message}`);
        throw e;
      } finally { running.delete(id); }
    }

    // Go home and dump. What stays: food (setting), the keep list, a fisherman's rod and
    // junk (the fishing plugin throws junk away), a gatherer's tools and armour.
    function keepFor(id, bot, cfg) {
      const kept = keepMatcher(cfg.keepItems), foods = bot.registry?.foodsByName || {}, job = jobOf(id), junk = new Set(s.fishingJunk());
      return i => (cfg.keepFood && !!foods[i.name]) || kept(i.name)
        || (job === "fishing" && (i.name === "fishing_rod" || junk.has(i.name)))
        || TOOL.test(i.name) || flies(id, i)   // every dumping bot keeps its tools, weapons and armour, job or not (the owner)
        || (!!job && !!globalThis.TorikBotShared?.jobs?.[job]?.keep?.(i, id));
    }
    async function trip(id, bot, reason = "you asked it to", { travel = false, dump = null } = {}) {
      const cfg = s.configOf(id);
      const name = ctx.bots.list().find(b => b.id === id)?.name || `bot ${id}`;
      if (sorts(id)) throw Object.assign(new Error("The storage bot is already home"), { status: 409 });
      if (!bot?.entity) throw Object.assign(new Error("That bot is not in the world right now"), { status: 409 });
      if (bot.torikAlone?.() && !bot.torikStorage?.()) throw Object.assign(new Error("That bot is on its own (Base building) and doesn't use the chests"), { status: 409 });
      if (running.has(id)) throw Object.assign(new Error("That bot is already busy dropping its inventory"), { status: 409 });
      running.set(id, "home");
      const say = (text, kind) => ctx.bots.notify(id, `Home trip: ${text}`, kind);
      try {
        say(`${reason}; going home to dump the inventory`, "info");
        // dump(item, slot): what the job says must go in even if a keep rule would keep it (the farming
        // plugin's crops are food, but they are the harvest). Tools still stay unless it says so.
        const base = keepFor(id, bot, cfg), keep = dump ? (i, slot) => !dump(i, slot) && base(i, slot) : base;
        const result = await homeDump(bot, { cfg, keep, goals, say, travel,
          dropoffs: () => s.dropoffs(id), namedChests: s.namedChests, remember: s.remember,
          walk: (goal, description, ms) => walkFree(bot, goal, ms),
          check: () => { if (live.get(id) !== bot) throw new Error("Bot disconnected"); } });
        say(result.message, result.left ? "alert" : "info");
        ctx.log("info", `[${name}] Home trip: ${result.message}`);
        return result;
      } catch (e) {
        say(`failed: ${e.message}`, "alert"); ctx.log("warn", `[${name}] Home trip failed: ${e.message}`);
        throw e;
      } finally { running.delete(id); }
    }
    // Shared with the fishing and gathering plugins (looked up when used, so load order doesn't matter).
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.homeDump = {
      autoWhenFull: () => !!s.config().autoWhenFull,
      run: (id, bot, reason, opts) => trip(id, bot, reason, opts),
      // 1.6.2: run(..., { dump(item, slot) }) dumps those items even when a keep rule (food) would keep them.
      supportsDump: true,
      // The chest name bots must dump into, or null when any Drop-Off chest will do.
      namedChest: () => named(s.config()),
      // For a bot that is already home (gathering): put what dump(item, inventorySlot) says
      // into the named chest close by. Returns { stored, left, message }; throws if no chest took anything.
      dumpHere: (bot, { dump, say = () => {}, check = () => {}, walk }) => dumpNear(bot, { cfg: s.configOf(idOf(bot)), keep: (i, slot) => !dump(i, slot), goals, search: 64,
        dropoffs: () => s.dropoffs(idOf(bot)), namedChests: s.namedChests, remember: s.remember, say,
        walk: walk || ((goal, description, ms) => walkFree(bot, goal, ms)), check }),
      // 1.6.7: ask a bot to bring what it carries to the dump chest, through its job when it has one
      // (the same as Send home on the page). Returns { message }; throws when it can't go.
      sendHome: id => sendHome(id),
      // Known dump chests (named, or Drop-Off) within r blocks of the bot.
      chestsNear: (bot, r) => knownTargets(bot, { cfg: s.configOf(idOf(bot)), dropoffs: () => s.dropoffs(idOf(bot)), namedChests: s.namedChests, search: r })
    };
    function sendHome(id) {
      const bot = live.get(id);
      if (!bot?.entity) throw Object.assign(new Error("That bot is not in the world right now"), { status: 409 });
      if (sorts(id)) throw Object.assign(new Error("The storage bot is already home"), { status: 409 });
      if (controllerBusy(id)) return { message: "It's busy with a request (Controller page); it empties into the dumpchest when that's done" };
      const job = jobOf(id);
      if (job === "fishing" && shared.fishing?.requestTrip?.(id)) return { message: "It goes home to dump after this catch, then back to fishing" };
      if (job === "gathering" && shared.gathering?.goHome?.(id)) return { message: "It goes home to dump (Gathering home settings), then back to work" };
      const other = job && shared.jobs?.[job];
      if (other?.requestTrip?.(id)) return { message: `It goes home to dump, then back to ${other.label || job}` };
      trip(id, bot).catch(() => {});
      return { started: true, message: "Going home to dump…" };
    }

    // "Dump all bots": one bot at a time, each pauses its job, goes home, dumps into the
    // dump chest (keeping its job's tools), then goes back to its job. The storage bot is
    // left out: its job is sorting that chest, and the storage plugin empties its inventory.
    let queue = null;   // { started, finished, cancelled, current, list: [{ id, name, job, status, message }] }
    const PER_BOT_MS = 15 * 60000;
    const within = (p, ms, msg) => { let t; return Promise.race([p, new Promise(res => { t = setTimeout(() => res({ ok: false, message: msg }), ms); })]).finally(() => clearTimeout(t)); };
    async function dumpOne(entry) {
      const id = entry.id, bot = live.get(id);
      if (!bot?.entity) return { status: "skipped", message: "not in the world" };
      if (running.has(id)) return { status: "skipped", message: "already dropping its inventory" };
      const job = entry.job = jobOf(id);
      if (job === "storage") return { status: "skipped", message: "it's the storage bot now" };
      if (controllerBusy(id)) return { status: "skipped", message: "busy with a request (Controller page); it dumps when that's done" };
      const keep = keepFor(id, bot, s.config());
      if (!bot.inventory.items().some(i => !keep(i, i.slot))) return { status: "skipped", message: "nothing to dump" };
      const viaJob = job === "fishing" ? shared.fishing?.dumpTrip?.(id, "dump all bots") : job === "gathering" ? shared.gathering?.dumpTrip?.(id, "dump all bots")
        : job ? shared.jobs?.[job]?.dumpTrip?.(id, "dump all bots") ?? null : null;
      if (viaJob) {
        // The job's own runner pauses, makes the trip (with this plugin's dump), and goes back to work.
        const r = await within(viaJob, PER_BOT_MS, "took more than 15 minutes; moved on to the next bot");
        return { status: r.ok ? (r.left ? "partial" : "done") : "failed", message: r.message || (r.ok ? `dumped, back to ${job}` : "the trip didn't finish") };
      }
      const r = await trip(id, bot, "dump all bots");
      return { status: r.left ? "partial" : "done", message: r.message };
    }
    async function runQueue(q) {
      for (const e of q.list) {
        if (q.cancelled) { if (e.status === "waiting") { e.status = "cancelled"; } continue; }
        e.status = "going"; q.current = e.id;
        try { Object.assign(e, await dumpOne(e)); } catch (err) { e.status = "failed"; e.message = err.message; }
        ctx.log(e.status === "failed" ? "warn" : "info", `[${e.name}] Dump all bots: ${e.status}${e.message ? ` (${e.message})` : ""}`);
      }
      q.current = null; q.finished = Date.now();
      const count = st => q.list.filter(e => e.status === st).length;
      ctx.log("info", `Dump all bots finished: ${count("done")} done, ${count("partial")} partly, ${count("failed")} failed, ${count("skipped")} skipped${q.cancelled ? ", stopped early" : ""}`);
    }
    function dumpAll() {
      if (queue && !queue.finished) throw Object.assign(new Error("Dump all bots is already running"), { status: 409 });
      const list = ctx.bots.list().filter(b => b.id !== ctx.bots.storageBotId() && live.get(b.id)?.entity)
        .map(b => ({ id: b.id, name: b.name, job: jobOf(b.id), status: "waiting", message: "" }));
      if (!list.length) throw Object.assign(new Error("No bots are in the world (the storage bot isn't included: it sorts the dump chest)"), { status: 409 });
      const q = queue = { started: Date.now(), finished: null, cancelled: false, current: null, list };
      runQueue(q).catch(e => ctx.log("warn", `Dump all bots: ${e.message}`));
      return { message: `Dumping ${list.length} bot${list.length > 1 ? "s" : ""}, one at a time` };
    }
    function cancelDumpAll() {
      if (!queue || queue.finished) throw Object.assign(new Error("Dump all bots isn't running"), { status: 409 });
      queue.cancelled = true;
      return { message: "Stopping after the bot that's dumping now" };
    }

    // The storage bot drops through the task queue so it never collides with storage work.
    ctx.tasks.register("drop_inventory", async payload => {
      const bot = ctx.bot.getBot();
      if (!bot) throw new Error("Storage bot is offline");
      await run(ctx.bots.storageBotId(), bot, { ...payload, storage: true });
    }, { priority: 1 });

    function start(id, { mode = "auto", player } = {}) {
      if (!["auto", "chest", "player"].includes(mode)) throw Object.assign(new Error("Unknown mode"), { status: 400 });
      const bot = live.get(id);
      if (!bot?.entity) throw Object.assign(new Error("That bot is not in the world right now"), { status: 409 });
      if (running.has(id)) throw Object.assign(new Error("That bot is already dropping its inventory"), { status: 409 });
      if (sorts(id) && inOwn(id)) throw Object.assign(new Error("That storage bot puts everything away by itself"), { status: 409 });
      if (id === ctx.bots.storageBotId()) {
        const task = ctx.tasks.enqueue("drop_inventory", { mode, player });
        return { queued: true, taskId: task.id, message: "Queued on the storage bot's task list" };
      }
      run(id, bot, { mode, player }).catch(() => {});
      return { started: true, message: "Dropping…" };
    }

    ctx.bots.onConnect((bot, info) => {
      live.set(info.id, bot);
      bot.once("end", () => { if (live.get(info.id) === bot) live.delete(info.id); });
      onWhisper(bot, (username, message) => {
        const cfg = s.config();
        if (!cfg.whisperEnabled || String(message).trim().toLowerCase() !== cfg.whisperCommand.toLowerCase()) return;
        if (!s.isTrusted(username)) { ctx.bots.notify(info.id, `${username} whispered ${cfg.whisperCommand} but is not trusted: ignored`, "alert"); return; }
        try { start(info.id, { mode: "player", player: username }); ctx.bots.notify(info.id, `${username} asked for the inventory: walking over to drop it`, "info"); }
        catch (e) { ctx.bots.notify(info.id, `${username} asked for the inventory, but: ${e.message}`, "alert"); }
      });
    });

    // 1.6.3: put only the chosen inventory slots into the dump chest close by (the bot must be
    // home), e.g. one sword to upgrade at the anvil. Body: { slots: [44] }.
    ctx.http.post("/inventory-drop/:id/dump-slots", async (req, res) => {
      try {
        const id = Number(req.params.id), bot = live.get(id);
        if (!bot?.entity) return res.status(409).json({ error: "That bot is not in the world right now" });
        if (running.has(id)) return res.status(409).json({ error: "That bot is already dropping its inventory" });
        const slots = (Array.isArray(req.body?.slots) ? req.body.slots : []).map(Number).filter(Number.isInteger);
        if (!slots.length) return res.status(400).json({ error: "Give slots: [inventory slot numbers]" });
        const name = ctx.bots.list().find(b => b.id === id)?.name || `bot ${id}`;
        running.set(id, "dumping chosen slots");
        try {
          const r = await shared.homeDump.dumpHere(bot, { dump: (i, slot) => slots.includes(slot ?? i.slot), say: t => ctx.log("info", `[${name}] Dump slots: ${t}`),
            check: () => { if (live.get(id) !== bot) throw new Error("Bot disconnected"); } });
          ctx.log("info", `[${name}] Dump slots ${slots.join(", ")}: ${r?.message || "done"}`);
          res.json(r || { ok: true });
        } finally { running.delete(id); }
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    // 1.6.10: take off what one bot wears and put it in the dump chest. Body: { slots: [5, 6, 7, 8] }
    // (helmet, chestplate, leggings, boots). Only when asked here; nothing in TorikBot calls it.
    ctx.http.post("/inventory-drop/:id/take-off", async (req, res) => {
      try {
        const id = Number(req.params.id), bot = live.get(id);
        if (!bot?.entity) return res.status(409).json({ error: "That bot is not in the world right now" });
        if (running.has(id)) return res.status(409).json({ error: "That bot is already dropping its inventory" });
        if (sorts(id)) return res.status(409).json({ error: "Not for a storage bot" });
        if (controllerBusy(id)) return res.status(409).json({ error: "It's busy with a request (Controller page)" });
        const name = nameOf(id), check = () => { if (live.get(id) !== bot) throw new Error("Bot disconnected"); };
        const say = t => ctx.log("info", `[${name}] Take off: ${t}`);
        running.set(id, "taking off its armor");
        try {
          const r = await takeOff(bot, { id, check, say, combat: shared.combat, places: (Array.isArray(req.body?.slots) ? req.body.slots : []).map(Number),
            near: () => shared.homeDump.chestsNear(bot, 64), put: dump => shared.homeDump.dumpHere(bot, { dump, say, check }) });
          say(r.message); res.json(r);
        } finally { running.delete(id); }
      } catch (e) { ctx.log("warn", `Take off: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); }
    });
    // 1.6.4: read-only look at a bot's inventory slots (raw item data), for debugging.
    ctx.http.get("/inventory-drop/:id/slots", (req, res) => {
      try {
        const id = Number(req.params.id), bot = live.get(id);
        if (!bot?.inventory) return res.status(409).json({ error: "That bot is not in the world right now" });
        const want = req.query.slot != null ? String(req.query.slot).split(",").map(Number) : null;
        const out = [];
        bot.inventory.slots.forEach((it, slot) => {
          if (!it || (want && !want.includes(slot))) return;
          const o = { slot, name: it.name, count: it.count, customName: it.customName ?? null, displayName: it.displayName };
          if (want) { o.components = it.components ?? null; o.nbt = it.nbt ?? null; o.componentMap = it.componentMap ? Object.fromEntries([...it.componentMap].map(([k, v]) => [k, v])) : null; }
          out.push(o);
        });
        res.json({ id, slots: out });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    routes.mount(ctx.http, { settings: s, start, sendHome, dumpAll, cancelDumpAll, queue: () => queue, jobOf, jobLabels, running, live, bots: ctx.bots });
  }
};
