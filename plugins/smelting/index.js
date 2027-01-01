// TorikBot smelting plugin. Smelts items from storage in registered furnaces, blast
// furnaces and smokers, with three kinds of rules:
//   all   - always smelt everything of an input (e.g. all raw iron)
//   keep  - keep N of an output in the system (e.g. 1000 glass: smelts sand when below)
//   order - smelt N once (e.g. 100 stone)
// Which bot smelts is a setting:
//   - the storage bot (default): a "smelt_cycle" task on its serial queue, so it never runs
//     at the same time as sorting or a delivery, using the storage plugin's own clicks;
//   - any other bot: its own runner here. It takes items straight from the storage chests
//     and reports each chest's contents to the storage plugin (storage 1.18.0+).
// Input and fuel come out of the whole storage network or one chosen chest, and the storage
// index is updated for every chest touched. Smelted items go into the dumpchest.
const settingsStore = require("./src/store");
const recipes = require("./src/recipes");
const { plan, due } = require("./src/planner");
const { runCycle, sourceOf } = require("./src/cycle");
const { botOps, GEAR } = require("./src/ops-bot");
const routes = require("./src/routes");

module.exports = {
  name: "smelting",
  description: "Smelts items from storage in your furnaces: always smelt an item, keep a stock level, or one-off orders.",
  apiVersion: 1,
  init(ctx) {
    const store = settingsStore.create(ctx.db);
    store.config();
    const storage = () => { const s = globalThis.TorikBotShared?.storage; return s && s.version >= 1 && typeof s.withdraw === "function" ? s : null; };
    const state = { lastRun: 0, failures: 0 };
    const live = new Map();   // bot id -> mineflayer bot while connected
    ctx.bots.onConnect((bot, { id }) => { live.set(id, bot); bot.once?.("end", () => { if (live.get(id) === bot) live.delete(id); }); });
    const nameOf = id => ctx.bots.list().find(b => b.id === id)?.name || `bot ${id}`;
    // The smelting bot when it isn't the storage bot; null = the storage bot does it.
    const otherBot = () => { const id = store.config().botId, sid = ctx.bots.storageBotId(); return id == null || id === sid ? null : id; };
    let running = null;   // other-bot run: { botId, cancel, stage }

    const done = r => { state.failures = 0; store.setStatus({ running: false, lastMessage: r.message, lastError: null, lastRunAt: new Date().toISOString() }); return r; };
    const failed = e => { state.failures++; store.setStatus({ running: false, lastError: e.message, lastRunAt: new Date().toISOString() }); };

    ctx.tasks.register("smelt_cycle", async (payload, task, report) => {
      state.lastRun = Date.now();
      if (otherBot() != null) return { message: `Skipped: ${nameOf(otherBot())} is the smelting bot now` };
      store.setStatus({ running: true, startedAt: new Date().toISOString(), taskId: task.id, botId: ctx.bots.storageBotId() });
      try { return done(await runCycle({ ctx, store, storage, report, reason: payload?.reason || "scheduled" })); }
      catch (e) { failed(e); throw e; }
    });

    async function runOther(reason) {
      const id = otherBot(), S = storage();
      running = { botId: id, cancel: false, stage: "starting" };
      state.lastRun = Date.now();
      store.setStatus({ running: true, startedAt: new Date().toISOString(), taskId: null, botId: id });
      let lease = null;
      try {
        // Controller plugin: an Auto bot pauses its other job and dumps at home first.
        const ctrl = globalThis.TorikBotShared?.controller;
        if (ctrl) { running.stage = "waiting for the bot (Controller)"; lease = await ctrl.acquire(id, "smelting", { reason: `smelting (${reason})` }); }
        const bot = live.get(id);
        if (!bot?.entity) throw new Error(`${nameOf(id)} isn't in the world`);
        if (running.cancel) return done({ message: "Cancelled" });
        const ops = botOps({ ctx, S, cfg: store.config(), bot, botId: id, log: (l, t) => ctx.log(l, `[smelting] ${t}`),
          isCancelled: () => running?.cancel, isLive: () => live.get(id) === bot && !!bot.entity });
        return done(await runCycle({ ctx, store, storage, ops, reason, report: p => { if (running) running.stage = p.stage; } }));
      } catch (e) {
        failed(e);
        ctx.bots.notify(id, `Smelting stopped: ${e.message}`, "alert");
        ctx.log("warn", `[smelting] ${nameOf(id)}: ${e.message}`);
      } finally { lease?.release(); running = null; }
    }

    // Is there anything to do? (Same plan as a run, from the last known furnace contents.)
    function preview() {
      const S = storage(), id = otherBot(), bot = id != null ? live.get(id) : ctx.bot.getBot();
      if (!S) return null;
      const stackOf = n => bot?.registry?.itemsByName?.[n]?.stackSize || 64;
      const cfg = store.config();
      let from; try { from = sourceOf(cfg, S); } catch { return null; }
      return plan({ rules: store.rules(), furnaces: store.furnaces(), config: cfg, stackOf,
        stockOf: n => S.stock(n, from.opts), totalOf: n => S.totals(n) });
    }
    const pending = () => ctx.tasks.active("smelt_cycle").length > 0;
    function enqueue(reason) {
      const id = otherBot();
      if (id != null) {
        if (running) return { queued: false, message: "A smelting run is already going" };
        if (!live.get(id)?.entity) throw Object.assign(new Error(`${nameOf(id)} (the smelting bot) is not in the world`), { status: 409 });
        if (typeof storage()?.reportContents !== "function") throw Object.assign(new Error("A smelting bot that isn't the storage bot needs the storage plugin 1.18.0 or newer"), { status: 409 });
        runOther(reason);
        return { queued: true, message: `Smelting run started on ${nameOf(id)}` };
      }
      if (storage()?.basic || ctx.bots.storageBotId() == null) throw Object.assign(new Error("Choose the bot that smelts first"), { status: 409 });
      if (pending()) return { queued: false, message: "A smelting run is already queued or running" };
      const t = ctx.tasks.enqueue("smelt_cycle", { reason });
      return { queued: true, taskId: t?.id, message: "Smelting run queued for the storage bot" };
    }
    function stop() {
      if (running) { running.cancel = true; return { message: "Stopping after the current click" }; }
      const t = ctx.tasks.active("smelt_cycle")[0];
      if (t) { ctx.tasks.cancel(t.id); return { message: `Cancelled task #${t.id}` }; }
      return { message: "Nothing is running" };
    }

    // Automatic runs: switched on, the bot is free, and there's work.
    ctx.schedule.every(5000, () => {
      try {
        const cfg = store.config();
        if (!cfg.enabled || !storage()) return;
        const wait = cfg.intervalSeconds * 1000 * Math.min(16, 2 ** Math.min(4, state.failures));   // back off after failures
        // A load whose smelt time is up is collected right away, not at the next interval.
        const ready = state.failures === 0 && store.furnaces().some(f => f.enabled && due(f));
        if (!ready && Date.now() - state.lastRun < wait) return;
        if (ready && Date.now() - state.lastRun < 10000) return;
        const id = otherBot();
        if (id == null && (storage().basic || ctx.bots.storageBotId() == null)) return;   // no storage bot: a bot has to be chosen
        if (id != null) {
          if (running || !live.get(id)?.entity || typeof storage().reportContents !== "function" || storage().hasHold?.()) return;
        } else {
          if (ctx.tasks.automationPaused() || ctx.tasks.busy() || ctx.tasks.blocker()) return;
          if (ctx.bot.getState().status !== "online" || ctx.tasks.active().length) return;
        }
        const p = preview();
        state.lastRun = Date.now();
        if (p) store.setStatus({ needs: p.needs, plannedAt: new Date().toISOString() });
        if (p) askController(p.needs);
        // Your chests (no storage plugin): what they hold is only known after a look inside.
        if (p?.visit.length || (store.rules().some(r => r.enabled !== false) && storage().needsLook?.(live.get(id)))) enqueue("scheduled");
      } catch (e) { ctx.log("warn", `[smelting] Check failed: ${e.message}`); }
    });

    // Controller plugin: out of fuel -> a gathering bot fetches coal. Out of input -> only for
    // orders the controller placed (crafting asked for them); keep/all rules never ask.
    function bestInput(output) {
      const from = recipes.byOutput(output).map(r => r.input);
      const score = n => n.startsWith("raw_") ? 0 : !/_ore$|ancient_debris/.test(n) ? 1 : 2;
      return from.sort((a, b) => score(a) - score(b))[0] || null;
    }
    function askController(needs) {
      const ctrl = globalThis.TorikBotShared?.controller; if (!ctrl || !needs) return;
      const rules = store.rules();
      let fuelAsked = false;
      for (const [id, n] of Object.entries(needs)) {
        const note = String(n?.note || "");
        if (/no fuel/i.test(note) && !fuelAsked) {
          fuelAsked = true;
          try { const r = ctrl.need({ from: "smelting", kind: "fuel", item: "coal", count: 64 }); if (r.ok && !r.already && !r.shared) ctx.log("info", `[smelting] Out of fuel: asked for coal (request #${r.request.id})`); } catch {}
        }
        const rule = rules.find(x => x.id === id);
        if (rule?.type === "order" && /^controller:/.test(rule.ref || "") && /nothing to smelt|ran out/i.test(note)) {
          const input = rule.input && rule.input !== "*" ? rule.input : bestInput(rule.output);
          const want = Math.max(1, (rule.amount || 0) - (rule.loaded || 0));
          try { const r = ctrl.need({ from: "smelting", kind: "input", item: input, count: want, ref: rule.ref }); if (r.ok && !r.shared && !r.already) ctx.log("info", `[smelting] Order for ${rule.output} is short of ${input}: asked for ${want} (request #${r.request.id})`); } catch {}
        }
      }
    }

    // One job per bot: show "Smelting" as the bot's job, and keep Drop inventory's
    // "Send home & dump" / "Dump all bots" from pulling it away mid-run.
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.jobs = shared.jobs || {};
    shared.jobs.smelting = {
      label: "Smelting", kind: "on-demand",
      has: id => id != null && id === otherBot(),
      // For the Progress page. When the storage bot smelts, that is a task of the storage.
      progress: id => { const l = store.status(); return { doing: running?.botId === id ? running.stage : "", runs: l.botId === id && l.lastRunAt ? { at: l.lastRunAt, ok: !l.lastError, why: l.lastError } : null }; },
      requestTrip: id => running?.botId === id,
      dumpTrip: id => running?.botId === id ? Promise.resolve({ ok: true, message: "smelting: it puts everything into the dumpchest when this run ends" }) : null,
      keep: item => GEAR.test(item.name)
    };
    function chooseBot(botId) {
      if (botId === undefined) return;
      if (botId === null || botId === "") return;
      const id = Number(botId);
      if (!ctx.bots.list().some(b => b.id === id)) throw Object.assign(new Error("Unknown bot"), { status: 400 });
      if (running && running.botId !== id) throw Object.assign(new Error("Wait for the current smelting run to finish"), { status: 409 });
      if (id === ctx.bots.storageBotId()) return;
      ctx.bots.mainStorageOnly?.(id);
      const ctrl = shared.controller;
      if (ctrl) { if (id === otherBot()) return; const why = ctrl.allows(id, "smelting"); if (why) throw Object.assign(new Error(why), { status: 409 }); return; }
      for (const [name, j] of Object.entries(shared.jobs || {})) {
        if (name === "smelting") continue;
        let has = false; try { has = !!j?.has?.(id); } catch {}
        if (has) throw Object.assign(new Error(`That bot already has the ${j.label || name} job. Stop it first, or pick another smelting bot.`), { status: 409 });
      }
    }

    // For the controller plugin: smelting orders that crafting asks for.
    shared.smelting = {
      inputFor: output => bestInput(output),
      order(output, amount, { ref = null } = {}) {
        if (!store.config().enabled) throw new Error("smelting is switched off on the Smelting page");
        const r = store.addRule({ type: "order", output, amount, input: "*" });
        const list = store.rules(); const x = list.find(y => y.id === r.id); x.ref = ref; store.saveRules(list);
        return { id: r.id };
      },
      orderStatus(id) {
        const r = store.rules().find(x => x.id === id); if (!r) return null;
        return { status: r.status, collected: r.collected || 0, loaded: r.loaded || 0, amount: r.amount, note: store.status().needs?.[id]?.note || null };
      },
      cancelOrder(id) { try { store.updateRule(id, { enabled: false }); return true; } catch { return false; } },
      setOrderAmount(id, amount) { try { store.updateRule(id, { amount }); return true; } catch { return false; } },
      // The controller saw an order of its own stand still with its input in storage: run now.
      kick(reason = "controller") { try { state.lastRun = 0; state.failures = 0; return enqueue(reason); } catch (e) { return { queued: false, message: e.message }; } }
    };

    routes.mount(ctx.http, { ctx, store, storage, preview, enqueue, stop, recipes, chooseBot, live, otherBot, running: () => running, nameOf });
  },
  shutdown() {}
};
