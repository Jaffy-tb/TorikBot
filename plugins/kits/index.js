// TorikBot kits plugin. Build gear presets (a piece of armour, a tool or a weapon with the
// enchantments it should get) and kits (gear presets plus extras like food and totems) on the
// Kits page, then order a kit (it arrives packed in a shulker box) or a single piece.
// Its own bot does the work at its own anvil with the Auto anvil plugin's code (never the Auto
// anvil's bot, the owner 2026-12-16), plus optional helper bots:
// it takes plain gear from storage (or has the crafting plugin make it, ProjectE red matter
// gear included), takes the books (or has the Auto anvil make them from the librarian's books),
// puts the books on in the cheapest order, farming XP with the XP farm for each step, and packs
// the kit into a shulker box.
// Needs core rc.50, Auto anvil 1.1.0 (borrow/request), storage 1.21.1 (ProjectE items by key),
// crafting 1.5.0 (ProjectE recipes), XP farm 1.0.7+.
const store = require("./src/store");
const missing = require("./src/missing");
const { createRunner, newTeam } = require("./src/runner");
const lib = require("./src/core-lib");
let stopAll = () => {}, stopWatch = () => {};

module.exports = {
  // In a thread with bots of the main base (core threads/): what open orders wait for. The kits bots stay in the main program.
  remote(ctx) {
    const s = store.create(ctx.db), orders = require("./src/claims").create(s), shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {}; shared.jobs = shared.jobs || {};
    shared.jobs.kits = { label: "Kits", kind: "on-demand", has: id => s.running() && [s.config().botId, ...(s.config().helpers || [])].includes(id), openOrders: orders.open, claims: orders.claims, making: () => false };
  },
  name: "kits",
  description: "Kits: order gear with enchantments, or whole kits packed in a shulker box.",
  apiVersion: 1,
  init(ctx) {
    const live = new Map();
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    const info = id => ctx.bots.list().find(b => b.id === id);
    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const CI = () => lib("customItems");
    let serverEnchants = null;
    // Item names: from an online bot, else minecraft-data. ProjectE keys or names too.
    function registry() {
      const b = [...live.values()].find(x => x?.registry);
      if (b?.registry) return b.registry;
      try { return require("minecraft-data")(process.env.MC_VERSION || "26.1"); } catch { return null; }
    }
    function itemName(input) {
      const raw = String(input || "").trim().toLowerCase().replace(/^minecraft:/, ""), id = raw.replace(/\s+/g, "_");
      const ci = CI();
      if (ci.isKey(raw)) return raw;
      if (ci.isKey(ci.PREFIX + id)) return ci.PREFIX + id;
      const reg = registry(); if (!reg) throw fail(409, "No item data yet: log a bot in first");
      if (reg.itemsByName[id]) return id;
      const byLabel = Object.values(reg.itemsByName).find(i => i.displayName?.toLowerCase() === raw);
      if (byLabel) return byLabel.name;
      throw fail(400, `Unknown item "${input}"`);
    }
    const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots)$|^(shears|bow|crossbow|trident|mace|shield|elytra|fishing_rod|turtle_helmet|brush|flint_and_steel)$/;
    const isGear = item => GEAR.test(CI().baseOf(item));
    const stackSize = item => registry()?.itemsByName?.[CI().baseOf(item)]?.stackSize || 64;
    const label = item => CI().isKey(item) ? CI().labelOf(item) : registry()?.itemsByName?.[item]?.displayName || item;
    const s = store.create(ctx.db, { itemName, stackSize, isGear }), miss = missing.create(s);
    try { const n = s.recoverInterrupted(); if (n) ctx.log("info", `Kits: ${n} order${n === 1 ? "" : "s"} stopped by a restart went back to the queue`); } catch (e) { ctx.log("warn", `Kits: requeueing interrupted orders: ${e.message}`); }

    // The kits bot: its own (Kits page).
    const botId = () => s.config().botId ?? null;
    // The owner: a bot joining a job takes the settings a bot already doing that work has: the anvil spot
    // from the Auto anvil, the XP farm settings from the Auto anvil's bot (or the main kits bot).
    function inherit() {
      const c = s.config(), an = shared.anvil?.config?.() || {}, patch = {};
      if (!c.anvil && an.anvil) patch.anvil = an.anvil;
      if (Object.keys(patch).length) { s.setConfig(patch); ctx.log("info", "Kits: took the Auto anvil's anvil spot"); }
      const from = [an.botId, botId()].find(x => x != null && !shared.xpfarm?.ready?.(x));
      for (const id of [botId(), ...(c.helpers || [])]) {
        if (id == null || from == null || id === from || !shared.xpfarm?.ready?.(id)) continue;
        try { if (shared.xpfarm.adopt?.(from, id)) ctx.bots.notify(id, `Kits: took ${nameOf(from)}'s XP farm settings (change them on the XP farm page)`, "info"); } catch (e) { ctx.log("warn", `Kits: copying XP farm settings: ${e.message}`); }
      }
    }
    let runner = null, runnerBot = null;
    const xpPaused = new Set();
    // Several bots (the owner): the main runner on the Auto anvil's bot, a helper runner on each extra
    // bot. They share piece claims and take turns at the XP farm and the anvil (team).
    const helpers = new Map();   // id -> { runner, bot }
    const team = newTeam();
    team.alive = id => (id === runnerBot && !!runner) || helpers.has(id);
    async function busy(id) {
      const xp = shared.jobs?.xpfarm;
      if (!xpPaused.has(id) && xp?.has?.(id) && shared.controller?.pausedJob?.(id) !== "xpfarm") { try { await xp.pause(id); xpPaused.add(id); } catch (e) { ctx.log("warn", `Kits: pausing the XP farm failed: ${e.message}`); } }
    }
    function idle(id) { if (xpPaused.delete(id)) { try { shared.jobs?.xpfarm?.resume?.(id); } catch {} } }
    const nameOf = id => info(id)?.name || `bot ${id}`;
    const make = (id, bot, helper) => createRunner({ bot, id, store: s, goals: ctx.bot.goals, walk: lib("hands").walker(bot), team, helper, name: nameOf(id),
      online: () => info(id)?.state?.status === "online" && live.get(id) === bot && !!bot.entity,
      notify: (text, kind) => ctx.bots.notify(id, text, kind),
      log: (level, msg) => ctx.log(level, `[${nameOf(id)}] ${msg}`),
      onBusy: () => busy(id), onIdle: () => idle(id) });
    function begin(id, bot) { runner = make(id, bot, false); runnerBot = id; runner.start(); }
    function end() { const id = runnerBot; runner?.stop(); runner = null; runnerBot = null; if (id != null) idle(id); }
    function endHelper(id) { const h = helpers.get(id); if (!h) return; helpers.delete(id); h.runner.stop(); idle(id); }
    function syncHelpers() {
      const want = new Set(s.running() ? (s.config().helpers || []).filter(id => id !== botId()) : []);
      for (const [id, h] of helpers) if (!want.has(id) || live.get(id) !== h.bot || !h.bot.entity) endHelper(id);
      for (const id of want) {
        const bot = live.get(id); if (helpers.has(id) || !bot?.entity) continue;
        inherit();
        const r = make(id, bot, true); helpers.set(id, { runner: r, bot }); r.start();
      }
    }
    function startRunner() {
      end();
      try { inherit(); } catch {}
      const id = botId(), bot = live.get(id);
      syncHelpers();
      if (!s.running() || id == null || !bot?.entity) return;
      begin(id, bot);
    }
    stopAll = () => { end(); for (const id of [...helpers.keys()]) endHelper(id); };
    // The Auto anvil's bot can change: follow it. Helper bots come and go with the settings.
    const follow = setInterval(() => { if (s.running() && botId() !== runnerBot) startRunner(); else syncHelpers(); }, 5000);
    const oldStop = stopAll; stopAll = () => { clearInterval(follow); oldStop(); };

    // Every chest any bot closes (core containers events): a chest of enchanted books named
    // after an enchantment is remembered with its books, so a kit counts the books in the
    // librarian's chests (the owner: "the Critical book chest is full and it doesn't figure it out").
    try {
      const watch = (ctx.lib || globalThis.TorikBotLib)?.containers;
      if (watch?.on) stopWatch = watch.on("closed", e => {
        if (!e?.title) return;
        const B = lib("trade").books, k = B.key(e.title);
        const list = (e.items || []).filter(i => i?.name === "enchanted_book");
        if (!k || (!list.length && !s.bookChests()[k])) return;
        const n = B.enchantNamer(s.registry() || undefined);
        const books = list.flatMap(it => { const st = B.storedEnchants(it, n); return st.length === 1 ? Array(it.count || 1).fill(`${B.key(st[0].name)}:${st[0].level}`) : []; });
        s.setBookChest(k, { name: e.title, books, pos: e.pos || null, at: Date.now() });
      });
    } catch {}
    ctx.bots.onConnect((bot, b) => {
      // 1.1.44: replaced before its "end" came (a changed VPN), on a core older than rc.174: the runner
      // went on with the dead connection for an hour, and none was started for the new one.
      if (live.has(b.id) && live.get(b.id) !== bot) { if (runnerBot === b.id) end(); endHelper(b.id); }
      live.set(b.id, bot);
      lib("trade").books.watchRegistry(bot, list => { serverEnchants = list; });
      bot.once("end", () => { if (live.get(b.id) !== bot) return; live.delete(b.id); if (runnerBot === b.id) end(); endHelper(b.id); });
      if (s.running() && b.id === botId()) setTimeout(() => { if (live.get(b.id) === bot && !runner) startRunner(); }, 4000);
    });

    shared.jobs = shared.jobs || {};
    const orders = require("./src/claims").create(s);
    shared.jobs.kits = {
      label: "Kits", kind: "on-demand",
      has: id => s.running() && (id === botId() || (s.config().helpers || []).includes(id)),
      requestTrip: id => (runnerBot === id && !!runner?.state?.order) || !!helpers.get(id)?.runner.state.order,
      busy: id => (runnerBot === id && !!runner?.state?.order) || !!helpers.get(id)?.runner.state.order,
      dumpTrip: id => (runnerBot === id && runner?.state?.order) || helpers.get(id)?.runner.state.order ? Promise.resolve({ ok: true, message: "building a kit; it puts things away itself" }) : null,
      // 1.1.27: other jobs (the XP farm's sword fetch) leave gear alone while a kit order is open:
      // the XP farm took the finished Bot Sword out of storage and order #37 waited for it forever.
      // 1.1.34: the read-only order list (parsed once per change), not a fresh parse per question.
      openOrders: () => orders.open(),
      // claims(item): an open order is waiting for this piece (a live item or a storage index row):
      // a preset's item with nothing on it but enchantments that preset wants, at its levels.
      // Any other gear in storage is free to take (1.1.29: with one order open for days the XP
      // bots couldn't take any XP Boost sword, not even their own).
      claims: item => orders.claims(item),
      // making(id, item): bot id builds kits right now and this carried piece fits an open order,
      // so the XP farm puts no other books on it.
      making: (id, item) => (id === runnerBot || helpers.has(id)) && shared.jobs.kits.claims(item),
      keep: item => item.name === "enchanted_book" || /shulker_box$/.test(item.name) || isGear(item.name) || item.name === "totem_of_undying"
    };

    function setRunning(on) {
      if (on) {
        if (!shared.anvil?.makeOn) throw fail(409, "Kits needs the Auto anvil plugin 1.2.0 or newer (its code makes the books and puts them on).");
        if (botId() == null) throw fail(409, "Pick the kits bot first (Kits page → Settings).");
        if (botId() === ctx.bots.storageBotId?.()) throw fail(409, "The storage bot can't build kits. Pick another bot.");
        ctx.bots.mainStorageOnly?.(botId());
        if (shared.anvil?.running?.() && shared.anvil?.botId?.() === botId()) throw fail(409, "That bot runs the Auto anvil job. Pick another bot for kits (or another bot for the Auto anvil).");
        inherit();
        if (!s.config().anvil) throw fail(409, "Set the kits anvil first (Kits page → Settings).");
        if (!s.config().packSpot) ctx.bots.notify(botId(), "Kits: set the packing spot (Kits page) before ordering kits; single gear orders work without it", "info");
      }
      s.setRunning(on);
      ctx.bots.rolesChanged?.();
      ctx.log("info", `Kits ${on ? "started" : "stopped"} from the dashboard`);
      if (on) startRunner(); else end();
    }

    // Enchantment names for the forms: the server's (SuperEnchants too), the librarian's list, vanilla.
    function enchantList() {
      const B = lib("trade").books, out = new Map();
      const add = (name, max, custom) => { const k = B.key(name); if (!k) return; const o = out.get(k); out.set(k, { name: o?.name || name, max: Math.max(max || 1, o?.max || 1), custom: !!(custom || o?.custom) }); };
      for (const e of serverEnchants || s.registry() || []) add(e.name, e.max, !B.MAX[e.id]);
      for (const w of s.librarian()?.wanted || []) add(w.name, 1, false);
      for (const id of B.ALL) add(B.displayName(id), B.MAX[id], false);
      return [...out.values()].sort((a, b) => (b.custom - a.custom) || a.name.localeCompare(b.name));
    }
    function gearItems() {
      const reg = registry(), out = [];
      for (const k of CI().keys()) if (isGear(k)) out.push({ name: k, label: CI().labelOf(k), projecte: true });
      for (const i of Object.values(reg?.itemsByName || {})) if (GEAR.test(i.name)) out.push({ name: i.name, label: i.displayName });
      return out;
    }
    // Planned anvil steps for each gear preset (vanilla prices; the anvil's real price wins).
    function estimate(g) {
      const B = lib("trade").books, n = B.enchantNamer(s.registry() || undefined);
      const ids = new Map((n.list || []).map(e => [B.key(e.name), e.id]));
      const books = g.enchants.map(e => ({ name: e.name, level: e.level, id: ids.get(B.key(e.name)) || B.ALL.find(id => B.key(B.displayName(id)) === B.key(e.name)) || e.name, rc: 0 }));
      const p = require("./src/order").plan({ rc: 0 }, books, { limit: s.config().limit, cap: s.config().costCap, merge: !!s.config().mergeBooks, bookMult: B.bookMult, points: B.pointsForLevel });
      return p ? { steps: p.steps.length, levels: p.levels, points: p.points, maxStep: p.maxStep, overLimit: !!p.overLimit } : { tooExpensive: true };
    }

    const view = () => {
      const id = botId(), bot = live.get(id);
      return {
        config: s.config(), defaults: store.DEFAULTS, running: s.running(), shulkers: store.SHULKERS,
        missing: miss.list(), mustNames: [...missing.MUST], mustItems: [...missing.MUST_ITEMS],
        gear: s.gear().map(g => ({ ...g, enchants: g.enchants.map(e => ({ ...e, must: missing.mustEnchant(e) })), label: label(g.item), estimate: estimate(g) })),
        kits: s.kits().map(k => ({ ...k, slots: s.slotsOf(k), extras: k.extras.map(x => ({ ...x, must: missing.mustExtra(x), label: label(x.item) })) })),
        orders: s.orders(), job: runner ? runner.view() : null,
        helpers: (s.config().helpers || []).map(hid => { const h = helpers.get(hid), b = live.get(hid); return { id: hid, name: nameOf(hid), online: !!b?.entity, xp: b?.experience?.level ?? null, xpReady: shared.xpfarm?.ready ? shared.xpfarm.ready(hid) : null, job: h ? h.runner.view() : null }; }),
        bots: ctx.bots.list().filter(b => !b.storageBot).map(b => ({ id: b.id, name: b.name })),
        enchantments: enchantList(), gearItems: gearItems(),
        anvil: shared.anvil ? { running: shared.anvil.running?.(), botId: id, botName: id != null ? info(id)?.name || `bot ${id}` : null, spot: s.config().anvil || shared.anvil.config?.().anvil || null, autoAnvilBot: shared.anvil.botId?.() ?? null } : null,
        plugins: { anvil: !!shared.anvil?.makeOn, crafting: !!shared.crafting?.request, storage: !!shared.storage?.reportContents, storageKeys: !!shared.storage?.customKeys, xpfarm: !!shared.xpfarm?.farmTo, xpReady: id != null && shared.xpfarm?.ready ? shared.xpfarm.ready(id) : null },
        bot: bot?.entity ? { status: info(id)?.state?.status || "offline", xp: bot.experience?.level ?? 0, position: (p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }))(bot.entity.position) } : null
      };
    };
    const handle = fn => (req, res) => { try { const extra = fn(req); res.json({ ...(extra || {}), ...view() }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const botOf = () => { const bot = live.get(botId()); if (!bot?.entity) throw fail(409, "Bring the kits bot into the game first"); return bot; };
    ctx.http.get("/kits", (req, res) => res.json(view()));
    ctx.http.put("/kits/config", handle(req => { s.setConfig(req.body || {}); try { inherit(); } catch {} }));   // a new kits bot: the follow timer moves the job
    // Kits anvil = the anvil the kits bot looks at.
    ctx.http.post("/kits/anvil-here", handle(() => {
      const hit = botOf().blockAtCursor?.(5);
      if (!hit || !/anvil$/.test(hit.name)) throw fail(409, `The kits bot isn't looking at an anvil within 5 blocks${hit ? ` (it sees ${hit.name})` : ""}.`);
      s.setConfig({ anvil: hit.position });
      return { message: `Kits anvil set to ${hit.position.x} ${hit.position.y} ${hit.position.z}` };
    }));
    ctx.http.post("/kits/start", handle(() => setRunning(true)));
    ctx.http.post("/kits/stop", handle(() => setRunning(false)));
    ctx.http.post("/kits/gear", handle(req => ({ message: `Saved "${s.saveGear(req.body || {}).name}"` })));
    ctx.http.delete("/kits/gear/:id", handle(req => { if (!s.removeGear(req.params.id)) throw fail(404, "No such preset"); }));
    ctx.http.post("/kits/kits", handle(req => ({ message: `Saved kit "${s.saveKit(req.body || {}).name}"` })));
    ctx.http.delete("/kits/kits/:id", handle(req => { if (!s.removeKit(req.params.id)) throw fail(404, "No such kit"); }));
    ctx.http.post("/kits/orders", handle(req => { const o = s.addOrder(req.body || {}); return { message: `Ordered ${o.count} x ${o.name}` }; }));
    ctx.http.delete("/kits/orders/:id", handle(req => {
      const id = Number(req.params.id), o = s.orders().find(x => x.id === id);
      if (!o) throw fail(404, "No such order");
      if (o.status === "running" && runner) throw fail(409, "That order is running. Stop Kits first.");
      s.removeOrder(id);
    }));
    ctx.http.post("/kits/orders/:id/retry", handle(req => { if (!s.updateOrder(Number(req.params.id), { status: "queued", retryAt: null, message: "queued again" })) throw fail(404, "No such order"); }));
    // Don't wait any longer for something missing: the kits that can go without it do so from now on.
    ctx.http.post("/kits/missing/:key/leave-out", handle(req => {
      const k = String(req.params.key), r = miss.get(k);
      if (!r) throw fail(404, "That isn't missing any more");
      if (s.config().leaveOut === false) throw fail(409, 'Tick "Make a kit without what can\'t be had for a while" in the settings first');
      miss.leaveNow(k);
      for (const o of s.orders()) if (o.status === "waiting") s.updateOrder(o.id, { retryAt: null });
      return { message: `Kits are made without ${r.what} until it's there again` };
    }));
    // Packing spot = on top of the block the bot looks at. Output chest = the chest it looks at.
    ctx.http.post("/kits/pack-here", handle(() => {
      const hit = botOf().blockAtCursor?.(5);
      if (!hit) throw fail(409, "The bot isn't looking at a block within 5 blocks. Turn it toward the floor where the shulker box should go (Bot Control), or type the spot.");
      const p = hit.position.offset(0, 1, 0);
      s.setConfig({ packSpot: { x: p.x, y: p.y, z: p.z } });
      return { message: `Packing spot set to ${p.x} ${p.y} ${p.z} (on top of the ${hit.name})` };
    }));
    ctx.http.post("/kits/output-here", handle(() => {
      const hit = botOf().blockAtCursor?.(5);
      if (!hit || !/(chest|barrel)$/.test(hit.name)) throw fail(409, `The bot isn't looking at a chest or barrel within 5 blocks${hit ? ` (it sees ${hit.name})` : ""}.`);
      s.setConfig({ outputChest: hit.position, output: "chest" });
    }));
  },
  shutdown() { stopAll(); stopWatch(); }
};
