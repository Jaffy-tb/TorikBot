// TorikBot crafting plugin.
// Tell it what to craft (many items at once if you like). The crafting bot asks the storage
// bot for the ingredients (they come out of storage through the storage plugin, so its item
// counts update right away), takes them from the supply chest, crafts at the nearest
// crafting table and puts the results into the dumpchest for the storage bot to sort.
const storeMod = require("./src/store");
const recipes = require("./src/recipes");
const condenser = require("./src/condenser");
const { createWorker } = require("./src/worker");
let activeWorker = null;

module.exports = {
  name: "crafting",
  description: "Crafts items from storage at a crafting table and sends the results to the dumpchest.",
  apiVersion: 1,
  init(ctx) {
    const store = storeMod.create(ctx.db);
    const live = new Map();   // bot id -> mineflayer bot while connected
    const nameOf = id => ctx.bots.list().find(b => b.id === id)?.name || `bot ${id}`;
    const err = (status, message) => Object.assign(new Error(message), { status });

    ctx.bots.onConnect((bot, { id }) => {
      live.set(id, bot);
      bot.once("end", () => { if (live.get(id) === bot) live.delete(id); });
    });

    const worker = createWorker({
      store, goals: ctx.bot.goals,
      log: (level, message, details) => ctx.log(level, message, details),
      notify: (id, text, kind) => ctx.bots.notify(id, text, kind),
      botOf: id => live.get(id) || null,
      relog: (bot, reason) => ctx.bot.resetSession?.(bot, reason),
      botName: nameOf,
      // Only deliveries that haven't started: cancelling a running task pauses the storage bot's automation.
      cancelTask: id => { try { if (ctx.db.prepare("SELECT status FROM tasks WHERE id=?").get(id)?.status === "queued") ctx.tasks.cancel(id); } catch {} }
    });

    activeWorker = worker;

    // The crafting bot shows a "crafting" role; it can't also be the storage bot.
    ctx.bots.addRole?.(b => b.id === store.config().botId ? "crafting" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => to === store.config().botId ? "That bot is the crafting bot. Choose another crafting bot on the Crafting page first." : null);

    // Item data: from an online bot, else minecraft-data for the version the bots speak.
    function registry() {
      const b = live.get(store.config().botId) || [...live.values()].find(x => x?.registry);
      if (b?.registry) return b.registry;
      try { return require("minecraft-data")(process.env.MC_VERSION || "26.1"); } catch { return null; }
    }
    // "Oak Planks", "oak planks", "minecraft:oak_planks" -> oak_planks
    function itemName(input) {
      const reg = registry(); if (!reg) throw err(409, "No item data yet: log a bot in first");
      const raw = String(input || "").trim().toLowerCase().replace(/^minecraft:/, "");
      const id = raw.replace(/\s+/g, "_");
      if (reg.itemsByName[id]) return id;
      // ProjectE items: "projecte:red_matter_sword", "red_matter_sword" or "Red Matter Sword".
      const ci = recipes.custom();
      if (ci) { const k = ci.isKey(raw) ? raw : ci.isKey(ci.PREFIX + id) ? ci.PREFIX + id : null; if (k) return k; }
      const byLabel = Object.values(reg.itemsByName).find(i => i.displayName?.toLowerCase() === raw);
      if (byLabel) return byLabel.name;
      throw err(400, `Unknown item "${input}"`);
    }
    // Red and dark matter count as makeable once the Matter Condenser's position is set.
    const canMake = (reg, name) => recipes.recipesFor(reg).has(name) || (condenser.isProduct(name) && !!store.config().condenser);
    // Not to be made, but the shop may have it (1.8.0). An order for it is a purchase.
    // what: what it's for (src/purpose.js).
    const purposeOf = (name, requester = null, purpose = null) => worker.purpose.of({ item: name, requester, purpose });
    const toBuy = (reg, name, what = purposeOf(name)) => worker.buying.itself(reg, name, undefined, what);
    // Leather can also be made from rabbit hide: with that in storage it's crafted.
    const addOrder = (reg, name, n, requester = null, purpose = null) => {
      const api = worker.storageApi();
      const buy = toBuy(reg, name, purposeOf(name, requester, purpose)) && !(canMake(reg, name) && api && !recipes.plan(reg, [{ name, count: n }], x => api.stock(x, { plain: true })).missing.size);
      return store.add(name, n, buy ? { type: "buy" } : null, requester, purpose);
    };
    const canGet = (reg, name, what = purposeOf(name)) => canMake(reg, name) || toBuy(reg, name, what);
    const noRecipe = (reg, name) => condenser.isProduct(name) ? `${recipes.nameLabel(reg, name)} is made in the Matter Condenser: set its position in Settings on the Crafting page first` : `${recipes.nameLabel(reg, name)} has no crafting recipe`;
    function parseItems(body) {
      const list = Array.isArray(body?.items) ? body.items : body?.item ? [{ name: body.item, count: body.count }] : [];
      if (!list.length) throw err(400, "Say what to craft");
      if (list.length > 100) throw err(400, "At most 100 items at once");
      const reg = registry();
      return list.map(x => {
        const name = itemName(x.name);
        const count = Math.floor(Number(x.count));
        if (!Number.isSafeInteger(count) || count < 1 || count > 100000) throw err(400, `How many ${name}? (1 to 100000)`);
        if (!canGet(reg, name)) { const why = worker.buying.whyNot(name, purposeOf(name)); throw err(400, `${noRecipe(reg, name)}${why ? `, and ${why}` : ""}`); }
        return { name, count };
      });
    }
    const handle = fn => async (req, res) => {
      try { res.json(await fn(req)); }
      catch (e) { res.status(e.status || 400).json({ error: e.message }); }
    };

    function view() {
      const cfg = store.config();
      const api = worker.storageApi();
      let supplyChests = [];
      try { supplyChests = api ? api.bringToChests() : []; } catch {}
      const storageId = ctx.bots.storageBotId?.();
      const reg = registry();
      const labelOf = n => recipes.nameLabel(reg, n);
      return {
        config: cfg,
        storageApi: !!api,
        storageBotId: storageId,
        bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, online: !!live.get(b.id)?.entity || b.state?.status === "online", storage: b.id === storageId })),
        supplyChests,
        running: worker.status(),
        condenser: cfg.condenser ? { ...store.condenserState(), role: store.chestRoleAt(cfg.condenser) } : null,
        orders: store.orders(100).map(o => ({ ...o, label: labelOf(o.item), fromRule: store.ruleOf(o)?.id || null, buy: store.ruleOf(o)?.type === "buy" })),
        buying: worker.buying.view(),
        rules: (() => { const notes = worker.ruleNotes(); return store.rules().map(r => {
          const ing = r.type === "all" ? Object.keys(require("./src/rules").reserveFor(reg, { ...r, keep: 1 })) : [];
          return { ...r, label: labelOf(r.output), ingredients: ing.map(labelOf).slice(0, 3).join(" / "), note: notes[r.id] || (r.enabled ? "Checked when nothing urgent is queued" : "Off") };
        }); })()
      };
    }

    ctx.http.get("/crafting", (req, res) => res.json(view()));
    ctx.http.get("/crafting/items", handle(() => {
      const reg = registry(); if (!reg) throw err(409, "No item data yet: log a bot in first");
      return { items: [...recipes.craftable(reg), ...(store.config().condenser ? Object.keys(condenser.PRODUCTS).map(name => ({ name, label: recipes.nameLabel(reg, name) })) : [])] };
    }));
    ctx.http.put("/crafting/config", handle(req => {
      const b = req.body || {};
      if (b.botId != null && b.botId !== "") {
        const id = Number(b.botId);
        if (!ctx.bots.list().some(x => x.id === id)) throw err(400, "Unknown bot");
        if (id === ctx.bots.storageBotId?.()) throw err(409, "The storage bot can't be the crafting bot: it has to fetch the ingredients. Pick another bot.");
        ctx.bots.mainStorageOnly?.(id);
        if (worker.status() && store.config().botId !== id) throw err(409, "Wait for the current order to finish before changing the crafting bot");
        // Controller plugin on: the bot's Strict/Auto mode decides. Without it, one job per bot.
        const ctrl = globalThis.TorikBotShared?.controller;
        if (ctrl && store.config().botId !== id) { const why = ctrl.allows(id, "crafting"); if (why) throw err(409, why); }
        if (!ctrl) for (const [name, j] of Object.entries(globalThis.TorikBotShared?.jobs || {})) {
          if (name === "crafting") continue;
          let has = false; try { has = !!j?.has?.(id); } catch {}
          if (has) throw err(409, `That bot already has the ${j.label || name} job. Stop it first, or pick another crafting bot.`);
        }
      }
      const cfg = store.setConfig(b);
      ctx.bots.rolesChanged?.();
      return { config: cfg, message: "Saved" };
    }));
    // What an order would take from storage and craft, with the current stock.
    ctx.http.post("/crafting/preview", handle(req => {
      const items = parseItems(req.body);
      const api = worker.storageApi(); if (!api) throw err(409, "Needs the storage plugin 1.17.0 or newer");
      const reg = registry();
      const rest = items.filter(x => !condenser.isProduct(x.name)), matter = key => items.filter(x => x.name === key).reduce((n, x) => n + x.count, 0);
      const p = recipes.plan(reg, rest, n => api.stock(n, { plain: true }), worker.planOpts(rest.length === 1 ? purposeOf(rest[0].name) : "order"));
      // Dark matter an item lacks is made on the way, so what is missing then is diamond blocks.
      let dark = matter(condenser.DARK);
      if (store.config().condenser) { dark += p.missing.get(condenser.DARK) || 0; p.missing.delete(condenser.DARK); }
      const need = condenser.blocksFor(condenser.KEY, matter(condenser.KEY)) + condenser.blocksFor(condenser.DARK, dark);
      if (need) {
        const spare = Math.max(0, api.stock(condenser.BLOCK, { plain: true }) - store.config().condenserKeepBlocks), have = Math.min(need, spare);
        if (have) p.take.set(condenser.BLOCK, (p.take.get(condenser.BLOCK) || 0) + have);
        if (need > have) p.missing.set(condenser.BLOCK, (p.missing.get(condenser.BLOCK) || 0) + need - have);
      }
      return { ...recipes.describe(reg, p), slots: recipes.slotsNeeded(reg, p) };
    }));
    ctx.http.post("/crafting/orders", handle(req => {
      const items = parseItems(req.body);
      const reg = registry(), added = items.map(x => addOrder(reg, x.name, x.count));
      setTimeout(() => worker.tick().catch(e => ctx.log("warn", `[crafting] ${e.message}`)), 50);
      return { orders: added, message: `Queued ${added.length} order${added.length === 1 ? "" : "s"}` };
    }));
    ctx.http.post("/crafting/orders/:id/cancel", handle(req => {
      const id = Number(req.params.id); const o = store.order(id);
      if (!o) throw err(404, "No such order");
      if (o.status === "running") { worker.cancel(id); return { message: "Cancelling: the bot puts what it has back into the dumpchest" }; }
      if (o.status === "queued" || o.status === "waiting") {
        worker.dropOwn(id);
        store.update(id, { status: "cancelled", message: o.status === "waiting" ? "Cancelled while waiting for ingredients" : "Cancelled before it started" });
        // Nothing is bought any more for an order nobody wants.
        try { globalThis.TorikBotShared?.controller?.dropBuys?.(`crafting:${id}`); } catch {}
        return { message: "Cancelled" };
      }
      throw err(409, "That order has already finished");
    }));
    ctx.http.post("/crafting/orders/:id/retry", handle(req => {
      if (!store.retry(Number(req.params.id))) throw err(409, "Only a failed or cancelled order can be tried again");
      // Tried again by hand: the controller forgets the cooldowns for this order's ingredients.
      try { globalThis.TorikBotShared?.controller?.clearCooldownsFor?.(`crafting:${Number(req.params.id)}`); } catch {}
      return { message: "Queued again; it continues from what was already made" };
    }));
    ctx.http.delete("/crafting/orders/:id", handle(req => {
      if (!store.remove(Number(req.params.id))) throw err(409, "A running order can't be removed (cancel it first)");
      worker.dropOwn(Number(req.params.id));
      return { message: "Removed" };
    }));
    ctx.http.post("/crafting/orders/clear", handle(() => ({ message: `Removed ${store.clearFinished()} finished order(s)` })));
    ctx.http.post("/crafting/pause", handle(req => {
      const cfg = store.setConfig({ paused: !!req.body?.paused });
      return { config: cfg, message: cfg.paused ? "Paused: the current order finishes, then it waits" : "Running" };
    }));
    // Standing rules: craft everything into an item (keeping some of the ingredient), or keep N in stock.
    ctx.http.post("/crafting/rules", handle(req => {
      const b = req.body || {};
      const output = itemName(b.output);
      if (!(b.type === "keep" ? canGet : canMake)(registry(), output)) throw err(400, noRecipe(registry(), output));
      if (condenser.isProduct(output) && b.type !== "keep") throw err(400, "For Red Matter and Dark Matter use a keep-in-stock rule: say how much to keep");
      const r = store.addRule({ type: b.type, output, keep: b.keep, target: b.target });
      worker.checkRulesNow(); consumesCache.at = 0;
      return { rule: r, message: "Rule added" };
    }));
    ctx.http.put("/crafting/rules/:id", handle(req => { const r = store.updateRule(req.params.id, req.body || {}); if (!r.enabled) worker.dropRuleBuys(r.id); worker.checkRulesNow(); consumesCache.at = 0; return { rule: r, message: "Saved" }; }));
    ctx.http.delete("/crafting/rules/:id", handle(req => { if (!store.removeRule(req.params.id)) throw err(404, "No such rule"); worker.dropRuleBuys(req.params.id); consumesCache.at = 0; return { message: "Rule removed" }; }));
    ctx.http.post("/crafting/condenser/resume", handle(() => {
      store.setCondenserState({ ...store.condenserState(), stopped: null, stoppedDark: null });
      worker.checkRulesNow();
      return { message: "The condenser may be used again" };
    }));
    ctx.http.post("/crafting/buying/resume", handle(() => { worker.buying.resume(); worker.checkRulesNow(); return { message: "Buying may go on" }; }));
    ctx.http.post("/crafting/empty-supply", handle(() => worker.emptySupplyNow()));

    // Drop inventory's job registry (1.5.0+): show "Crafting" as the bot's job, and keep
    // "Send home & dump" / "Dump all bots" from pulling the bot away mid-order (it already
    // empties into the dumpchest after every round).
    const sharedAll = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    sharedAll.jobs = sharedAll.jobs || {};
    const busyOn = id => worker.status()?.botId === id;
    sharedAll.jobs.crafting = {
      label: "Crafting", kind: "on-demand",
      has: id => id === store.config().botId,
      // For the Progress page: its orders, and those that failed lately.
      progress: () => ({ orders: [...store.active(), ...store.failedToday()].map(o => ({ id: o.id, what: o.item, made: o.made, count: o.count, status: o.status, why: o.message })) }),
      requestTrip: id => busyOn(id),
      dumpTrip: id => busyOn(id) ? Promise.resolve({ ok: true, message: "crafting: it puts everything into the dumpchest when this round ends" }) : null,
      keep: item => require("./src/worker").GEAR.test(item.name)
    };
    // Which Bring-To chest is the supply chest, so other plugins that ask the storage bot
    // for items (librarian) can use a different Bring-To chest when there is one.
    // request(): other plugins queue an order (librarian asks for books when it runs low).
    // An open order for the same item from the same requester is reused, not doubled.
    // purpose: "trade" for what is sold to villagers, so nothing is bought for it. Else it's for that item itself.
    function request(item, count, { requester = "plugin", purpose = null } = {}) {
      const name = itemName(item), n = Math.floor(Number(count));
      if (!Number.isSafeInteger(n) || n < 1 || n > 100000) throw err(400, "count must be 1 to 100000");
      if (!canGet(registry(), name, purposeOf(name, requester, purpose))) throw err(400, noRecipe(registry(), name));
      if (store.config().botId == null) throw err(409, "no crafting bot is set (Jobs → Crafting)");
      const open = store.active().find(o => o.item === name && o.requester === requester);
      if (open) return open;
      const o = addOrder(registry(), name, n, String(requester).slice(0, 40), purpose);
      ctx.log("info", `[crafting] ${requester} asked for ${n} ${name} (order #${o.id})`);
      setTimeout(() => worker.tick().catch(e => ctx.log("warn", `[crafting] ${e.message}`)), 50);
      return o;
    }
    // consumes() (1.6.0, the owner: diamonds were packed into shulker boxes before the diamond-block
    // rule could use them): the items an enabled rule takes from storage, { name: kept }, so
    // storage's shulker compacting leaves them (and the amount the rule keeps back) loose.
    // "all" rules always; "keep" rules only while they are short. Needs a crafting bot set.
    let consumesCache = { at: 0, map: {} };
    function consumes() {
      if (Date.now() - consumesCache.at < 15000) return consumesCache.map;
      const out = {};
      try {
        if (store.config().botId != null) {
          const reg = registry(), api = worker.storageApi(), R = require("./src/rules");
          for (const r of store.rules()) {
            if (!r.enabled) continue;
            if (r.type === "keep") { let have = Infinity; try { have = api?.totals ? api.totals(r.output) : Infinity; } catch {} if (have >= (r.target || 0)) continue; }
            for (const n of Object.keys(R.reserveFor(reg, { ...r, type: "all", keep: 1 }))) out[n] = Math.max(out[n] || 0, r.type === "all" ? Number(r.keep) || 0 : 0);
          }
        }
      } catch (e) { ctx.log("warn", `[crafting] consumes(): ${e.message}`); }
      consumesCache = { at: Date.now(), map: out };
      return out;
    }
    // preview() (1.7.5, for Base building): what making these would take, without ordering anything.
    // held: amounts of items the asker takes from storage itself. { made: [items with a recipe], take, missing }.
    function preview(items, held = {}) {
      const reg = registry(), api = worker.storageApi(), able = items.filter(i => canMake(reg, i.name));
      const p = recipes.plan(reg, able, n => Math.max(0, (api?.stock?.(n, { plain: true }) || 0) - (held[n] || 0)), worker.planOpts(able.length === 1 ? able[0].name : "build"));
      return { made: able.map(i => i.name), take: Object.fromEntries(p.take), missing: Object.fromEntries(p.missing) };
    }
    sharedAll.crafting = { ...require("./src/buy-api").create({ store, worker, registry, log: ctx.log }), consumes, preview, heldBack: worker.purpose.heldBack, supplyChestId: () => { const v = store.config().supplyChestId; return v == null ? null : Number(v); }, busyOn,
      request };

    ctx.status.add?.(() => ({ crafting: worker.status() }));
    ctx.schedule.every(3000, () => { worker.tick().catch(e => ctx.log("warn", `[crafting] ${e.message}`)); });
  },
  // Before a restart: no new batch or order starts, and the running one stops at its next safe point.
  shutdown() { activeWorker?.stop(); }
};
