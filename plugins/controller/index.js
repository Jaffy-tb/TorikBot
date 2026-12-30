// TorikBot controller plugin: bots with more than one job.
//   Strict bot: does exactly the one job you gave it (a fisher always fishes); never takes requests.
//   Auto bot:   any number of on-demand jobs (Crafting, Smelting, Gathering requests) plus one
//               ongoing job (Fishing, Gathering, Mob farm). A request pauses the ongoing job, runs
//               Drop inventory's home dump, does the work, then goes back to the ongoing job.
// Jobs ask each other for items through it: crafting short of cobblestone sends a gathering
// bot for it, crafting short of iron ingots queues a smelting order, smelting short of fuel
// sends a gathering bot for coal. See src/controller.js for the loop guards.
const storeMod = require("./src/store");
const { createController } = require("./src/controller");

module.exports = {
  name: "controller",
  description: "Lets a bot hold several jobs (Strict or Auto bots) and lets crafting, smelting and gathering ask each other for items.",
  apiVersion: 1,
  init(ctx) {
    const store = storeMod.create(ctx.db);
    const live = new Map();
    ctx.bots.onConnect((bot, { id }) => { live.set(id, bot); bot.once?.("end", () => { if (live.get(id) === bot) live.delete(id); }); });
    const err = (status, message) => Object.assign(new Error(message), { status });

    const c = createController({
      store,
      bots: () => ctx.bots.list(),
      botOf: id => live.get(id) || null,
      storageBotId: () => ctx.bots.storageBotId?.(),
      notify: (id, text, kind) => ctx.bots.notify(id, text, kind),
      log: (level, message) => ctx.log(level, message)
    });

    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.controller = {
      version: 1,
      allows: c.allows, mode: c.mode, jobsOf: c.jobsOf,
      acquire: c.acquire, busy: c.busy, hold: c.hold, pausedJob: c.pausedJob,
      request: c.request, clearCooldown: c.clearCooldown, clearCooldownsFor: c.clearCooldownsFor, supply: c.supply, need: c.need, status: c.status,
      routeFor: (item, purpose = "job") => c.routeFor(item, purpose), gets: c.gets, dropBuys: c.dropBuys,   // 1.1.0: "buy" is a route too; gets() is without it
      // 1.0.10: crafting cancels requests its order no longer needs (it called cancel(), which wasn't here,
      // so a cancelled smelt of 475 iron ingots and its 512 raw iron gathering kept running).
      cancel: c.cancel,
      tell: c.tell, listen: c.listen   // messages between jobs (book-taken: anvil -> librarian)
    };
    ctx.bots.addRole?.(b => store.bot(b.id).mode === "auto" ? "auto" : null);

    const handle = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
    ctx.http.get("/controller", (req, res) => res.json(c.view()));
    ctx.http.put("/controller/config", handle(req => { store.setConfig(req.body || {}); return c.view(); }));
    ctx.http.put("/controller/bots/:id", handle(req => {
      const id = Number(req.params.id), b = req.body || {};
      if (!ctx.bots.list().some(x => x.id === id)) throw err(404, "No such bot");
      if (b.mode === "strict" && c.jobsOf(id).filter(j => j.name !== "gather-requests").length > 1) throw err(409, `That bot has ${c.jobsOf(id).map(j => j.label).join(", ")}. Stop all but one of them before making it Strict.`);
      if (b.gatherRequests === true) {
        if (id === ctx.bots.storageBotId?.()) throw err(409, "The storage bot can't take gathering requests");
        if ((b.mode || store.bot(id).mode) !== "auto") throw err(409, "Only Auto bots take gathering requests. Switch it to Auto first.");
      }
      const before = store.bot(id);
      store.setBot(id, { mode: b.mode });
      if (b.gatherRequests === true && !before.gatherRequests) {
        const why = c.allows(id, "gather-requests");
        if (why) { store.setBot(id, { mode: before.mode }); throw err(409, why); }
      }
      store.setBot(id, b);
      if (store.bot(id).mode === "strict" && store.bot(id).gatherRequests) store.setBot(id, { gatherRequests: false });
      ctx.bots.rolesChanged?.();
      ctx.log("info", `[controller] ${ctx.bots.list().find(x => x.id === id)?.name}: ${store.bot(id).mode === "auto" ? "Auto" : "Strict"} bot${store.bot(id).gatherRequests ? ", takes gathering requests" : ""}`);
      return c.view();
    }));
    // A request by hand (to test a gathering bot, or top up an item).
    ctx.http.post("/controller/requests", handle(req => {
      const b = req.body || {};
      const item = String(b.item || "").trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_");
      if (!item) throw err(400, "Which item?");
      const purpose = globalThis.TorikBotShared?.crafting?.purposeOf?.(item);   // something villagers trade for counts as that
      const kind = ["smelt", "gather", "buy"].includes(b.kind) ? b.kind : c.routeFor(item, purpose);
      if (!kind) throw err(400, `Nothing can gather, smelt or buy ${item}`);
      c.clearCooldown(kind, item);   // asked for by hand: no cooldown
      const r = c.request({ kind, item, count: b.count, from: "dashboard", ref: `dashboard:${Date.now()}`, purpose });
      if (!r.ok) throw err(409, r.reason);
      return { ...c.view(), message: r.shared ? `Added to request #${r.request.id}` : `Request #${r.request.id} queued` };
    }));
    ctx.http.post("/controller/requests/:id/cancel", handle(req => { if (!c.cancel(Number(req.params.id))) throw err(409, "That request has already finished"); return c.view(); }));
    ctx.http.post("/controller/requests/:id/retry", handle(req => { const r = c.retry(Number(req.params.id)); if (!r) throw err(409, "Only a failed or cancelled request can be sent again"); return { ...c.view(), message: r.id === Number(req.params.id) ? `Request #${r.id} sent again` : `Request #${r.id} for that item is already open` }; }));
    ctx.http.post("/controller/requests/clear", handle(() => { store.clearFinished(); return c.view(); }));

    ctx.status.add?.(() => ({ controller: { requests: store.open().length } }));
    ctx.schedule.every(3000, () => { c.tick().catch(e => ctx.log("warn", `[controller] ${e.message}`)); });
  },
  shutdown() {}
};
