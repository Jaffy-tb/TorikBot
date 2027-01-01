// TorikBot auto brewing plugin. Order a potion (with its strength: long/redstone or
// II/glowstone, and bottle kind: drinkable, splash/gunpowder or lingering/dragon's breath)
// and how many. The bot takes the ingredients out of storage itself, asks crafting / smelting
// for what storage lacks (glass bottles, blaze powder, fermented spider eyes ...), fills glass
// bottles with water, loads its brewing stands in the right order (blaze powder fuel too), and
// puts the finished potions into a chest you pick or into storage.
// Needs core rc.48 (brewing stands open through core's openChest).
const store = require("./src/store");
const { createRunner, BREWING_ITEMS } = require("./src/runner");
const R = require("./src/recipes");
const P = require("./src/potion");
const lib = require("./src/core-lib");
let stopAll = () => {};

module.exports = {
  name: "brewing",
  description: "Auto brewing: fills bottles with water, brews the potions you order in your brewing stands, and stores them.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map();
    let runner = null, runnerBot = null, lease = null;
    const info = id => ctx.bots.list().find(b => b.id === id);
    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    const botId = () => s.config().botId;

    function otherJob(id) {
      for (const [name, j] of Object.entries(shared.jobs || {})) {
        if (name === "brewing") continue;
        let has = false; try { has = !!j?.has?.(id); } catch {}
        if (!has) continue;
        if (shared.controller?.allows) return shared.controller.allows(id, "brewing");
        return String(j.label || name).toLowerCase();
      }
      return null;
    }
    // While an order runs: a controller lease (an ongoing job on an Auto bot pauses; no home
    // dump, it carries its ingredients). Given back while idle or waiting for ingredients.
    async function busy(id) {
      if (!lease && shared.controller?.acquire) { try { lease = await shared.controller.acquire(id, "brewing", { reason: "auto brewing", dump: false }); } catch (e) { ctx.log("warn", `Auto brewing: controller lease failed: ${e.message}`); } }
    }
    function idle() { if (lease) { try { lease.release(); } catch {} lease = null; } }
    function end() { runner?.stop(); runner = null; runnerBot = null; idle(); }
    function startRunner() {
      end();
      const id = botId(), bot = live.get(id);
      if (!s.running() || id == null || !bot?.entity) return;
      runner = createRunner({ bot, id, store: s, goals: ctx.bot.goals, walk: lib("hands").walker(bot),
        online: () => info(id)?.state?.status === "online" && live.get(id) === bot && !!bot.entity,
        notify: (text, kind) => ctx.bots.notify(id, text, kind),
        log: (level, msg) => ctx.log(level, `[${info(id)?.name || `bot ${id}`}] ${msg}`),
        onBusy: () => busy(id), onIdle: idle });
      runnerBot = id;
      runner.start();
    }
    stopAll = () => { stopDog(); end(); };

    // Watchdog: Auto brewing is on but its loop isn't running (it ended on an error): start it again.
    const dog = setInterval(() => { try { const id = botId(); if (s.running() && id != null && live.get(id)?.entity && !runner?.alive()) { ctx.log("warn", "Auto brewing wasn't running; starting it again"); startRunner(); } } catch {} }, 30000);
    dog.unref?.();
    const stopDog = () => clearInterval(dog);
    ctx.bots.onConnect((bot, b) => {
      if (runnerBot === b.id && live.get(b.id) !== bot) end();   // 1.3.6: replaced before its "end" came (a changed VPN), on a core older than rc.174
      live.set(b.id, bot);
      bot.once("end", () => {
        if (live.get(b.id) !== bot) return;
        live.delete(b.id);
        if (runnerBot === b.id) end();
      });
      if (s.running() && b.id === botId()) setTimeout(() => { if (live.get(b.id) === bot && !runner?.alive()) startRunner(); }, 3000);
    });

    shared.jobs = shared.jobs || {};
    shared.jobs.brewing = {
      label: "Auto brewing", kind: "on-demand",
      has: id => s.running() && id === botId(),
      // For the Progress page: how its orders get on.
      progress: () => ({ orders: s.orders().map(o => ({ id: o.id, what: store.idOf(o), made: o.made, count: o.count, status: o.status, why: o.message })) }),
      requestTrip: id => s.running() && id === botId(),
      dumpTrip: id => s.running() && id === botId() ? Promise.resolve({ ok: true, message: "running auto brewing; it puts its leftovers away itself" }) : null,
      keep: item => BREWING_ITEMS.has(item.name) || P.isBottle(item)
    };
    ctx.bots.addRole?.(b => s.running() && b.id === botId() ? "brewing" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.running() && to === botId() ? "That bot runs Auto brewing. Stop it first (Auto brewing page)." : null);

    function setRunning(on) {
      const c = s.config();
      if (on) {
        const why = store.missing(c); if (why) throw fail(400, why);
        if (c.botId === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't brew while it handles storage. Pick another bot.");
        ctx.bots.mainStorageOnly?.(c.botId);
        if (!lib("open").canOpen?.("brewing_stand")) throw fail(409, "Auto brewing needs TorikBot core rc.48 or newer (it opens brewing stands). Upload the new core first.");
        const other = otherJob(c.botId); if (other) throw fail(409, /[.]$/.test(other) ? other : `That bot is busy with ${other}. Stop it first.`);
      }
      s.setRunning(on);
      ctx.bots.rolesChanged?.();
      ctx.log("info", `Auto brewing ${on ? "started" : "stopped"} from the dashboard`);
      if (on) startRunner(); else end();
    }

    // What each open order will use: the steps and how many of each ingredient storage has.
    function preview() {
      const stock = n => { try { return shared.storage?.stock?.(n) || 0; } catch { return 0; } };
      const bot = live.get(botId());
      const carried = n => bot?.entity ? bot.inventory.items().filter(P.plainOf(n)).reduce((a, i) => a + i.count, 0) : 0;
      return s.orders().filter(o => o.status !== "done").map(o => {
        try {
          const pl = R.plan(o, n => carried(n) + stock(n)), loads = Math.ceil((o.count - (o.made || 0)) / 3);
          const per = {}; for (const st of pl.steps) per[st.ingredient] = (per[st.ingredient] || 0) + loads;
          per.glass_bottle = o.count - (o.made || 0);
          return { id: o.id, label: R.label(pl.target), steps: pl.steps.map(st => st.ingredient), needs: Object.entries(per).map(([item, n]) => ({ item, n, have: carried(item) + stock(item) })) };
        } catch (e) { return { id: o.id, error: e.message }; }
      });
    }
    const potionList = () => Object.entries(R.POTIONS).map(([id, p]) => ({ id, label: p.label, long: !!p.long, strong: !!p.strong }));
    const view = () => {
      const c = s.config(), bot = live.get(c.botId);
      return {
        config: c, defaults: store.DEFAULTS, missing: store.missing(c), running: s.running(), orders: s.orders(), rules: s.rules().map(r => ({ ...r, label: R.label(R.plan(r).target) })), preview: preview(), potions: potionList(),
        job: runner ? runner.view() : null, last: s.lastRun(),
        plugins: { storage: !!shared.storage?.reportContents, crafting: !!shared.crafting?.request, smelting: !!shared.smelting?.order, controller: !!shared.controller?.supply, core: !!lib("open").canOpen?.("brewing_stand") },
        bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", otherJob: otherJob(b.id) })),
        bot: bot?.entity ? { position: (p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }))(bot.entity.position) } : null
      };
    };
    const handle = fn => (req, res) => { try { const extra = fn(req); res.json({ ...(extra || {}), ...view() }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const botOf = () => { const bot = live.get(botId()); if (!bot?.entity) throw fail(409, "Pick the brewing bot and bring it into the game first"); return bot; };
    const looked = (bot, test, what) => {
      const hit = bot.blockAtCursor?.(5, b => test(b.name)) || bot.blockAtCursor?.(5);
      if (!hit || !test(hit.name)) throw fail(409, `The bot isn't looking at ${what} within 5 blocks${hit ? ` (it sees ${hit.name})` : ""}. Turn it toward it first (Bot Control), or type the spot.`);
      return { x: hit.position.x, y: hit.position.y, z: hit.position.z };
    };
    ctx.http.get("/brewing", (req, res) => res.json(view()));
    ctx.http.put("/brewing/config", handle(req => {
      if (s.running() && req.body?.botId !== undefined && Number(req.body.botId) !== botId()) throw fail(409, "Stop auto brewing before picking another bot.");
      s.setConfig(req.body || {});
    }));
    ctx.http.post("/brewing/start", handle(() => setRunning(true)));
    ctx.http.post("/brewing/stop", handle(() => setRunning(false)));
    ctx.http.post("/brewing/orders", handle(req => { const o = s.addOrder(req.body || {}); runner?.poke(); return { message: `Order added: ${o.count} x ${R.label(R.plan(o).target)}` }; }));
    ctx.http.delete("/brewing/orders/:id", handle(req => {
      const id = Number(req.params.id), o = s.orders().find(x => x.id === id);
      if (!o) throw fail(404, "No such order");
      if (o.status === "running" && runner) throw fail(409, "That order is running. Stop auto brewing first.");
      s.removeOrder(id);
    }));
    ctx.http.post("/brewing/orders/:id/retry", handle(req => { if (!s.updateOrder(Number(req.params.id), { status: "queued", retryAt: null, resumed: true, message: "queued again (finishes what is in the stands first)" })) throw fail(404, "No such order"); runner?.poke(); }));
    ctx.http.post("/brewing/stand-here", handle(() => {
      const p = looked(botOf(), n => n === "brewing_stand", "a brewing stand"), c = s.config();
      if (c.stands.some(q => q.x === p.x && q.y === p.y && q.z === p.z)) return { message: `That stand (${p.x} ${p.y} ${p.z}) is already on the list` };
      s.setConfig({ stands: [...c.stands, p] });
      return { message: `Brewing stand added at ${p.x} ${p.y} ${p.z}` };
    }));
    // Keep rules: keep a chest stocked with a potion (N of them, or full), checked every N minutes.
    // A rule or "Check now" needs the job running: start it when it's off (the owner, 2026-12-14:
    // "Check now" did nothing because Auto brewing was never started), or say what's missing.
    function ensureRunning() {
      if (s.running() && runner?.alive()) { runner.poke(); return ""; }
      if (s.running() && !runner?.alive()) { const b = live.get(botId()); if (!b?.entity) return ` The brewing bot isn't in the game, so it checks once it logs in.`; startRunner(); return ""; }
      const why = store.missing(s.config());
      if (why) return ` Auto brewing isn't running yet: ${why}`;
      try { setRunning(true); return " Auto brewing started."; } catch (e) { return ` Auto brewing isn't running: ${e.message}`; }
    }
    ctx.http.post("/brewing/rules", handle(req => { const r = s.addRule(req.body || {}); const note = ensureRunning(); return { message: `Keep rule added: ${r.full ? "keep the chest full of" : `keep ${r.keep}`} ${R.label(R.plan(r).target)} at ${r.chest.x} ${r.chest.y} ${r.chest.z}, checked every ${r.everyMinutes} min.${note}` }; }));
    ctx.http.delete("/brewing/rules/:id", handle(req => { if (!s.removeRule(Number(req.params.id))) throw fail(404, "No such rule"); }));
    ctx.http.post("/brewing/rules/:id/toggle", handle(req => { const r = s.rules().find(x => x.id === Number(req.params.id)); if (!r) throw fail(404, "No such rule"); s.updateRule(r.id, { enabled: !r.enabled }); runner?.poke(); }));
    ctx.http.post("/brewing/rules/:id/check", handle(req => {
      if (!s.updateRule(Number(req.params.id), { lastCheck: 0, note: "waiting for the bot to look" })) throw fail(404, "No such rule");
      const note = ensureRunning();
      if (!s.running()) throw fail(409, `Can't check the chest.${note}`);
      if (!runner) return { message: `It checks the chest once the brewing bot is in the game.${note}` };
      return { message: `The bot looks in the chest next${runner.view().status !== "idle" ? " (after what it's doing now)" : ""}.${note}` };
    }));
    ctx.http.post("/brewing/look-chest", handle(() => ({ chest: looked(botOf(), n => /(chest|barrel)$/.test(n), "a chest or barrel") })));
    ctx.http.post("/brewing/find-stands", handle(() => {
      const bot = botOf(), c = s.config(), me = bot.entity.position;
      const found = require("./src/stand").findStands(bot, [c.water, { x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) }], c.findRadius);
      if (!found.length) throw fail(404, `No brewing stands within ${c.findRadius} blocks of the bot${c.water ? " or the water" : ""}.`);
      const added = s.addStands(found);
      return { message: added.length ? `Added ${added.length} brewing stand${added.length === 1 ? "" : "s"}: ${added.map(p => `${p.x} ${p.y} ${p.z}`).join(", ")}` : `Found ${found.length}, all already on the list` };
    }));
    ctx.http.post("/brewing/water-here", handle(() => {
      // Water has no hit box, so the look ray passes through it: take the nearest still source
      // block or water cauldron within 4 blocks of the bot instead.
      const bot = botOf(), reg = bot.registry?.blocksByName || {};
      const ids = ["water", "water_cauldron"].map(n => reg[n]?.id).filter(x => x != null);
      const b = bot.findBlock?.({ matching: ids, maxDistance: 4, useExtraInfo: x => x.name === "water_cauldron" || Number(x.getProperties?.().level || 0) === 0 });
      if (!b) throw fail(409, "No still water source block or water cauldron within 4 blocks of the bot. Walk it next to the water first, or type the spot.");
      s.setConfig({ water: { x: b.position.x, y: b.position.y, z: b.position.z } });
      return { message: `Water set to ${b.position.x} ${b.position.y} ${b.position.z} (${b.name === "water" ? "water source" : "water cauldron"})` };
    }));
    ctx.http.post("/brewing/output-here", handle(() => {
      const p = looked(botOf(), n => /(chest|barrel)$/.test(n), "a chest or barrel");
      s.setConfig({ outputChest: p, output: "chest" });
      return { message: `Output chest set to ${p.x} ${p.y} ${p.z}` };
    }));
  },
  shutdown() { stopAll(); }
};
