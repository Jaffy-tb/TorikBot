// TorikBot auto anvil plugin. On a test server (custom enchants) two books of the same
// enchantment and level combine into the next level, past the vanilla maximum. Tell it an
// enchantment and a level (Fortune VI); the bot takes the books from the enchantment's chest
// (the librarian's chests) or storage, combines them pairwise in an anvil (lowest levels
// first), farms XP with the XP farm plugin up to each combine's price, places a new anvil when
// one breaks (spares from storage, crafted by the crafting plugin when storage has none), and
// puts the finished book into a chest you pick or into storage.
// Needs core rc.46 (anvils open, shared book reading, storage pulls) and XP farm 1.0.7 (farmTo).
const store = require("./src/store");
const { createRunner } = require("./src/runner");
const lib = require("./src/core-lib");
let stopAll = () => {};

module.exports = {
  name: "anvil",
  description: "Auto anvil: combines enchanted books of one enchantment up to the level you ask for, farming XP with the XP farm.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    // Kits 1.1.0-1.1.4 kept its own book jobs in this list (assignedTo); they're kits' own now.
    try { for (const o of s.orders()) if (o.assignedTo) s.removeOrder(o.id); } catch {}
    try { const n = s.recoverInterrupted(); if (n) ctx.log("info", `Auto anvil: ${n} order${n === 1 ? "" : "s"} stopped by a restart went back to the queue`); } catch (e) { ctx.log("warn", `Auto anvil: requeueing interrupted orders: ${e.message}`); }
    const live = new Map();
    let runner = null, runnerBot = null, xpPaused = false; let runnerObj = null;
    let serverEnchants = null;   // the enchantment registry a bot received this session
    const info = id => ctx.bots.list().find(b => b.id === id);
    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    const botId = () => s.config().botId;
    let lease = null;

    // Other jobs on this bot. The XP farm is fine: the anvil pauses it and uses it itself.
    function otherJob(id) {
      for (const [name, j] of Object.entries(shared.jobs || {})) {
        if (name === "anvil" || name === "xpfarm" || name === "kits") continue;   // kits borrows this bot between orders
        let has = false; try { has = !!j?.has?.(id); } catch {}
        if (!has) continue;
        if (shared.controller?.allows) return shared.controller.allows(id, "anvil");
        return String(j.label || name).toLowerCase();
      }
      return null;
    }

    // While an order runs: a controller lease (its requests wait, an ongoing job pauses; no
    // home dump, the bot carries books) and the bot's own XP farm job paused (the anvil job
    // farms with it itself). Between orders both are given back.
    async function busy(id) {
      if (!lease && shared.controller?.acquire) { try { lease = await shared.controller.acquire(id, "anvil", { reason: "auto anvil", dump: false }); } catch (e) { ctx.log("warn", `Auto anvil: controller lease failed: ${e.message}`); } }
      const xp = shared.jobs?.xpfarm;
      if (!xpPaused && xp?.has?.(id) && shared.controller?.pausedJob?.(id) !== "xpfarm") { try { await xp.pause(id); xpPaused = true; } catch (e) { ctx.log("warn", `Auto anvil: pausing the XP farm failed: ${e.message}`); } }
    }
    function idle(id) {
      if (lease) { try { lease.release(); } catch {} lease = null; }
      if (xpPaused) { xpPaused = false; try { shared.jobs?.xpfarm?.resume?.(id); } catch {} }
    }
    function begin(id, bot) {
      runner = createRunner({ bot, id, store: s, goals: ctx.bot.goals, walk: lib("hands").walker(bot), lentTo: () => lent?.owner || null,
        online: () => info(id)?.state?.status === "online" && live.get(id) === bot && !!bot.entity,
        notify: (text, kind) => ctx.bots.notify(id, text, kind),
        log: (level, msg) => ctx.log(level, `[${info(id)?.name || `bot ${id}`}] ${msg}`),
        onBusy: () => busy(id), onIdle: () => idle(id) });
      runnerBot = id; runnerObj = bot;
      runner.start();
    }
    function end() {
      const id = runnerBot;
      runner?.stop(); runner = null; runnerBot = null; runnerObj = null;
      if (id != null) idle(id);
    }
    function startRunner() {
      end();
      const id = botId(), bot = live.get(id);
      if (!s.running() || id == null || !bot?.entity) return;
      begin(id, bot);
    }
    stopAll = () => end();

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      lib("trade").books.watchRegistry(bot, list => { serverEnchants = list; });
      bot.once("end", () => {
        // 2026-12-21: a reconnect can land before the old session's "end": the runner then
        // stayed tied to the dead bot (job null, order "stopped") until the next restart.
        if (runnerBot === b.id && runnerObj === bot) end();
        if (live.get(b.id) !== bot) return;
        live.delete(b.id);
      });
      if (s.running() && b.id === botId()) setTimeout(() => { if (live.get(b.id) === bot && (!runner || runnerObj !== bot)) startRunner(); }, 3000);
    });
    // Watchdog (1.2.12): after the 2026-12-25 00:33 restart the runner never started (job null,
    // orders #19/#20 "interrupted ... picks up where it left off" for 30 min) although the bot was
    // online: the 3 s start after connect found no entity yet and nothing tried again. Every 30 s,
    // if the Auto anvil is switched on and its bot is in game with no runner (or a runner tied to
    // an old session), start it.
    const watchdog = setInterval(() => {
      try {
        const id = botId(), bot = id == null ? null : live.get(id);
        if (!s.running() || !bot?.entity) return;
        if (!runner || runnerObj !== bot) { ctx.log("info", "Auto anvil: the runner wasn't going for its bot; starting it"); startRunner(); }
      } catch (e) { ctx.log("warn", `Auto anvil: watchdog: ${e.message}`); }
    }, 30000);
    watchdog.unref?.();
    { const before = stopAll; stopAll = () => { clearInterval(watchdog); before(); }; }

    shared.jobs = shared.jobs || {};
    shared.jobs.anvil = {
      label: "Auto anvil", kind: "on-demand",
      has: id => s.running() && id === botId(),
      // Mid-job it carries the books it is combining: Send home / Dump all leave it alone.
      requestTrip: id => s.running() && id === botId(),
      // Mid-order (not just switched on): Auto eat waits for it and it eats between steps itself.
      busy: id => runnerBot === id && !!runner?.state?.order,
      dumpTrip: id => s.running() && id === botId() ? Promise.resolve({ ok: true, message: "running the auto anvil; it puts books away itself" }) : null,
      keep: item => item.name === "enchanted_book" || /(^|_)anvil$/.test(item.name)
    };
    // For other plugins (kits 1.0.0):
    //   request(name, level, count, { requester }) queues a book order (an open one for the same
    //     book from the same requester is reused) -> order; orderStatus(id) -> order or null.
    //   borrow(owner) lends the anvil bot between orders: null while an order runs, else
    //     { release() }. Queued orders wait until it is released.
    //   config() the anvil settings (bot, anvil spot, spares, maxCost).
    let lent = null;
    function request(name, level, count = 1, { requester = "plugin" } = {}) {
      const n = store.cleanName(name), open = s.orders().find(o => o.status !== "done" && !(o.status === "failed" && o.retryAt == null) && o.requester === requester && lib("trade").books.key(o.name) === lib("trade").books.key(n) && o.level === Number(level));
      if (open) return open;
      const o = s.addOrder({ name: n, level, count, requester });
      ctx.log("info", `Auto anvil: ${requester} asked for ${o.count} x ${o.name} ${o.level} (order #${o.id})`);
      return o;
    }
    // makeOn(bot, botId, { name, level, count, requester, config, notify, log }): that bot makes the
    // book itself with this plugin's code (the owner: kits bots "use the plugin to do the auto anvil
    // stuff" with no input from the Auto anvil's bot). config overrides the anvil settings (its own
    // anvil spot). The order is kept in the list, assigned to that bot, so the anvil bot never takes
    // it. -> { promise of the order when it ends (done | waiting | failed), stop() }.
    // record/save: the caller keeps the job ({ name, level, count, made, status, message }) in its
    // own settings; nothing goes into the Auto anvil's order list (the owner: kits does the anvil work
    // on its own). The result promise gives the record back when the run ends.
    // 1.2.13: bots running makeOn right now (id -> { name, level, by }), so other bots take turns.
    const makers = new Map();
    function makeOn(bot, id, { name, level, count = 1, config = {}, record = null, save = () => {}, notify = () => {}, log = (lv, m) => ctx.log(lv, m) } = {}) {
      const n = store.cleanName(name);
      const o = record && (record.made || 0) < record.count ? record : { id: `job-${id}-${Date.now()}`, name: n, level: Number(level), count, made: 0, status: "queued", message: "" };
      if (o.count - (o.made || 0) < count) o.count = (o.made || 0) + count;
      save(o);
      const own = { ...o };
      const view = { ...s, config: () => ({ ...s.config(), ...config }),
        orders: () => [own], nextOrder: () => own, waitingOrders: () => [],
        updateOrder: (oid, patch) => { if (oid !== own.id) return s.updateOrder(oid, patch); Object.assign(own, patch); save({ ...own }); return own; } };
      const r = createRunner({ bot, id, store: view, goals: ctx.bot.goals, walk: lib("hands").walker(bot),
        online: () => info(id)?.state?.status === "online" && live.get(id) === bot && !!bot.entity, notify, log });
      makers.set(id, { name: n, level: Number(level), view: () => r.view() });
      const promise = (async () => {
        try { await r.runOne(own); }
        catch (e) {
          const back = e?.name === "CancelledError" || e?.name === "InterruptedError" || s.INTERRUPTED.test(e?.message || "");
          view.updateOrder(own.id, back ? { status: "queued", message: `interrupted (${e.message}); picks up where it left off` } : { status: "failed", message: e.message });
        }
        finally { if (makers.get(id)) makers.delete(id); }
        return { ...own };
      })();
      return { order: own, promise, stop: () => r.stop(), view: () => r.view() };
    }
    // 1.2.13 (the owner: gathering bots "earning alot of xp ... auto switch them to combining fortune
    // books"): the cheapest pair of one enchantment's books ready to combine, from storage and the
    // enchantment's chest as last seen, and its price (the one the anvil showed before, else a guess).
    // -> { level, target, cost, known } | null.
    function combineReady(name, { max = Infinity } = {}) {
      const B = lib("trade").books, plan = require("./src/plan"), namer = B.enchantNamer(s.registry() || undefined), k = B.key(name);
      if (!k) return null;
      const one = item => { const l = B.storedEnchants(item, namer, [name]); return l.length === 1 && B.key(l[0].name) === k ? { level: l[0].level, rc: B.repairCost(item), id: l[0].id } : null; };
      const have = [];
      if (s.config().useChest) for (const b of s.chestSeen()[k]?.books || []) have.push({ ...b });
      if (s.config().useStorage) for (const r of s.storageBooks()) { const e = one({ ...r, name: "enchanted_book" }); if (e) for (let i = 0; i < (r.count || 1); i++) have.push(e); }
      const pair = plan.nextPair(have, max);
      if (!pair) return null;
      const [a, b] = pair, lv = a.level, learned = s.learned();
      const known = learned[plan.costKey(k, lv, a.rc || 0, b.rc || 0)];
      let cost = known;
      if (cost == null) { try { cost = plan.guessCost(a.id ?? have.find(x => x.id != null)?.id, lv, a.rc || 0, b.rc || 0, learned); } catch { cost = 30; } }
      if (!Number.isFinite(cost)) cost = 30;
      return { level: lv, target: lv + 1, cost, known: known != null };
    }
    // Why another bot shouldn't use the anvil now (null = free): the anvil bot is at it, another
    // bot is making books there, or it is lent (kits).
    function busyAtAnvil(forId) {
      // 1.2.15: a bot farming XP or waiting between combines isn't at the anvil (the kits bot held
      // it for its whole job while farming one level at a time, and no gathering bot got a turn).
      const away = st => ["farming XP", "waiting", "idle", "stopped", "failed"].includes(st?.status);
      for (const [mid, m] of makers) { let v = null; try { v = m.view?.(); } catch {} if (mid !== forId && !away(v)) return `${info(mid)?.name || `bot ${mid}`} is making ${m.name} books there`; }
      if (lent) return `lent to ${lent.owner}`;
      const st = runner?.state;
      if (s.running() && st?.order && ["working", "combining", "retrying", "starting"].includes(st.status)) { const o = typeof st.order === "object" ? st.order : s.orders().find(x => x.id === st.order); return `the anvil bot is working on ${o ? `${o.name} ${o.level}` : "an order"}`; }
      return null;
    }
    shared.anvil = {
      version: 3, isBusy: id => runnerBot === id,
      running: () => s.running(), botId, config: () => s.config(),
      request, orderStatus: oid => s.orders().find(o => o.id === Number(oid)) || null,
      borrow(owner) {
        if (lent) return lent.owner === owner ? lent : null;
        // Its own due orders come first (the owner: kits waited for 2 Protection VI books from this
        // anvil while it kept the bot borrowed, so the anvil never made them).
        if (runner?.state?.order || (s.running() && s.nextOrder())) return null;
        lent = { owner: String(owner), release() { if (lent === this) lent = null; } };
        return lent;
      },
      lentTo: () => lent?.owner || null,
      makeOn, combineReady, busyAtAnvil
    };
    ctx.bots.addRole?.(b => s.running() && b.id === botId() ? "anvil" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.running() && to === botId() ? "That bot runs the Auto anvil. Stop it first (Auto anvil page)." : null);

    function setRunning(on) {
      const c = s.config();
      if (on) {
        const why = store.missing(c); if (why) throw fail(400, why);
        if (c.botId === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't run the anvil while it handles storage. Pick another bot.");
        ctx.bots.mainStorageOnly?.(c.botId);
        const other = otherJob(c.botId); if (other) throw fail(409, /[.]$/.test(other) ? other : `That bot is busy with ${other}. Stop it first.`);
        const xpWhy = shared.xpfarm?.ready ? shared.xpfarm.ready(c.botId) : "the XP farm plugin (1.0.7 or newer) isn't running";
        if (xpWhy) ctx.bots.notify(c.botId, `Auto anvil: the XP farm isn't ready for this bot (${xpWhy}); combines stop when it needs levels`, "alert");
      }
      s.setRunning(on);
      ctx.bots.rolesChanged?.();
      ctx.log("info", `Auto anvil ${on ? "started" : "stopped"} from the dashboard`);
      if (on) startRunner(); else end();
    }

    // Names for the order form: the server's enchantments (SuperEnchants too), the librarian's list.
    function enchantList() {
      const B = lib("trade").books, out = new Map();
      const add = (name, max, custom) => { const k = B.key(name); if (!k) return; const o = out.get(k); out.set(k, { name: o?.name || name, max: Math.max(max || 1, o?.max || 1), custom: !!(custom || o?.custom) }); };
      for (const e of serverEnchants || s.registry() || []) add(e.name, e.max, !B.MAX[e.id]);
      for (const w of s.librarian()?.wanted || []) add(w.name, 1, false);
      for (const id of B.ALL) add(B.displayName(id), B.MAX[id], false);
      return [...out.values()].sort((a, b) => (b.custom - a.custom) || a.name.localeCompare(b.name));
    }
    // What the bot could build right now for each open order (storage index + the chest as last seen).
    function preview() {
      const B = lib("trade").books, plan = require("./src/plan"), namer = B.enchantNamer(s.registry() || undefined);
      const bot = live.get(botId()), rows = s.storageBooks(), seen = s.chestSeen();
      return s.orders().filter(o => o.status !== "done").map(o => {
        const k = B.key(o.name), one = item => { const l = B.storedEnchants(item, namer, [o.name]); return l.length === 1 && B.key(l[0].name) === k ? { level: l[0].level, rc: B.repairCost(item), id: l[0].id } : null; };
        const have = [];
        if (bot?.entity) for (const i of bot.inventory.items()) { const e = i.name === "enchanted_book" && one(i); if (e) have.push({ ...e, source: "inventory" }); }
        if (s.config().useChest) for (const b of seen[k]?.books || []) have.push({ ...b, source: "chest" });
        if (s.config().useStorage) for (const r of rows) { const e = one({ ...r, name: "enchanted_book" }); if (e) for (let i = 0; i < (r.count || 1); i++) have.push({ ...e, source: "storage" }); }
        const p = plan.planBooks(have, o.level), id = have[0]?.id;
        const est = p.short ? null : plan.estimateRun(p, o.level, { enchantId: id, enchantKey: k, learned: s.learned() });
        const count = lv => have.filter(b => b.level === lv).length;
        return { id: o.id, byLevel: p.byLevel, short: p.short, estimate: est, chestSeenAt: seen[k]?.at || null,
          have: [...new Set(have.map(b => b.level))].sort((a, b) => a - b).map(lv => ({ level: lv, n: count(lv) })) };
      });
    }

    const view = () => {
      const c = s.config(), bot = live.get(c.botId);
      return {
        config: c, defaults: store.DEFAULTS, missing: store.missing(c), running: s.running(), orders: s.orders(), preview: preview(), enchantments: enchantList(),
        job: runner ? runner.view() : null, last: s.lastRun(),
        plugins: { xpfarm: !!shared.xpfarm?.farmTo, xpReady: c.botId != null && shared.xpfarm?.ready ? shared.xpfarm.ready(c.botId) : null, crafting: !!shared.crafting?.request, storage: !!shared.storage?.reportContents, librarian: !!s.librarian() },
        bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", otherJob: otherJob(b.id) })),
        bot: bot?.entity ? { xp: bot.experience?.level ?? 0, position: (p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }))(bot.entity.position),
          anvils: bot.inventory.items().filter(i => /anvil$/.test(i.name)).length } : null
      };
    };
    const handle = fn => (req, res) => { try { const extra = fn(req); res.json({ ...(extra || {}), ...view() }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const botOf = () => { const bot = live.get(botId()); if (!bot?.entity) throw fail(409, "Pick the anvil bot and bring it into the game first"); return bot; };
    ctx.http.get("/anvil", (req, res) => res.json(view()));
    ctx.http.put("/anvil/config", handle(req => {
      const before = s.config().botId;
      if (s.running() && req.body?.botId !== undefined && Number(req.body.botId) !== before) throw fail(409, "Stop the auto anvil before picking another bot.");
      s.setConfig(req.body || {});
    }));
    // Diagnostics (1.2.12): what window a bot has open (titles, slots with names and lore), for
    // reading server GUIs such as /shop. Read-only; clicks nothing.
    ctx.http.get("/anvil/window/:id", (req, res) => {
      const bot = live.get(Number(req.params.id)), w = bot?.currentWindow;
      if (!w) return res.json({ open: false });
      const txt = v => { try { return typeof v === "string" ? v : JSON.stringify(v); } catch { return String(v); } };
      res.json({ open: true, title: txt(w.title), type: w.type, slots: w.slots.slice(0, w.inventoryStart ?? w.slots.length).map((it, slot) => it && { slot, name: it.name, count: it.count, display: it.customName || it.displayName,
        lore: txt((it.components || []).find(c => /lore/.test(String(c.type)))?.data ?? null).slice(0, 400) }).filter(Boolean) });
    });
    ctx.http.post("/anvil/start", handle(() => setRunning(true)));
    ctx.http.post("/anvil/stop", handle(() => setRunning(false)));
    ctx.http.post("/anvil/orders", handle(req => { const o = s.addOrder(req.body || {}); return { message: `Order added: ${o.count} x ${o.name} ${o.level}` }; }));
    ctx.http.delete("/anvil/orders/:id", handle(req => {
      const id = Number(req.params.id), o = s.orders().find(x => x.id === id);
      if (!o) throw fail(404, "No such order");
      if (o.status === "running" && runner) throw fail(409, "That order is running. Stop the auto anvil first.");
      s.removeOrder(id);
    }));
    // 1.2.13: move an order to the front of the queue (Fortune first).
    ctx.http.post("/anvil/orders/:id/first", handle(req => {
      const id = Number(req.params.id), list = s.orders(), i = list.findIndex(o => o.id === id);
      if (i < 0) throw fail(404, "No such order");
      const [o] = list.splice(i, 1); list.unshift(o);
      if (typeof s.saveOrders === "function") s.saveOrders(list); else throw fail(500, "can't reorder");
      return { message: `Order #${id} is first` };
    }));
    ctx.http.post("/anvil/orders/:id/retry", handle(req => { if (!s.updateOrder(Number(req.params.id), { status: "queued", message: "queued again" })) throw fail(404, "No such order"); }));
    // Anvil = the block the bot looks at: an anvil, or the block it should stand on.
    ctx.http.post("/anvil/anvil-here", handle(() => {
      const bot = botOf(), hit = bot.blockAtCursor?.(5);
      if (!hit) throw fail(409, "The bot isn't looking at a block within 5 blocks. Turn it toward the anvil first (Bot Control), or type the spot.");
      const p = /anvil$/.test(hit.name) ? hit.position : hit.position.offset(0, 1, 0);
      s.setConfig({ anvil: { x: p.x, y: p.y, z: p.z } });
      return { message: /anvil$/.test(hit.name) ? `Anvil set to ${p.x} ${p.y} ${p.z}` : `Anvil spot set to ${p.x} ${p.y} ${p.z} (on top of the ${hit.name}; it places one there)` };
    }));
    ctx.http.post("/anvil/output-here", handle(() => {
      const bot = botOf(), hit = bot.blockAtCursor?.(5);
      if (!hit || !/(chest|barrel)$/.test(hit.name)) throw fail(409, `The bot isn't looking at a chest or barrel within 5 blocks${hit ? ` (it sees ${hit.name})` : ""}.`);
      s.setConfig({ outputChest: hit.position, output: "chest" });
    }));
  },
  shutdown() { stopAll(); }
};
