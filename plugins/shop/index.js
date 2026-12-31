// TorikBot shop plugin: works a server's /shop menu for a bot. It finds its way through the pages by
// reading them, remembers what is sold and bought there and at what price, and buys or sells for other
// plugins that ask (TorikBotShared.shop, see README.md). By itself it never buys or sells anything.
// The older page calls (open, window, click, close) stay: every click there is one the caller asks for.
const { plain, describe } = require("./src/text");
const { create } = require("./src/memory");
const { createService } = require("./src/service"), { turn, stamp } = require("./src/menu");
const live = new Map();

module.exports = {
  name: "shop",
  description: "Works the server's /shop: reads what it sells and buys and for how much, and buys or sells for jobs that you allow to.",
  apiVersion: 1,
  init(ctx) {
    const server = () => { try { const v = JSON.parse(ctx.db.prepare("SELECT value FROM settings WHERE key='mc_server'").get()?.value || "null"); if (v?.host) return `${v.host}:${v.port || 25565}`; } catch {} return "server"; };
    const mem = create(ctx.db, server, item => { for (const b of live.values()) { const n = b.registry?.itemsByName?.[item]?.stackSize; if (n) return n; } return 64; }), shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    const service = createService({ mem, botOf: id => live.get(Number(id)), log: (l, m) => ctx.log(l, `Shop: ${m}`) }); shared.shop = service;
    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      bot.once("end", () => { if (live.get(b.id) === bot) live.delete(b.id); });
    });
    // What the bot has in hand right now, or null. A reading asked for by hand must not take its windows away.
    function workOf(id, start = false) {
      const s = globalThis.TorikBotShared || {}, ask = fn => { try { return !!fn(); } catch { return false; } };
      if (ask(() => s.crafting?.busyOn?.(id))) return "Crafting"; if (ask(() => s.gathering?.onRequest?.(id))) return "Gathering";
      for (const [name, j] of Object.entries(s.jobs || {})) {
        if (name === "storage" || !ask(() => j?.has?.(id))) continue;
        // Crafting and Smelting keep their bot between two orders: only one that is being worked on counts.
        if (["crafting", "smelting"].includes(name) ? ask(() => j.requestTrip?.(id) === true) : true) return j.label || name;
      }
      if (ask(() => ctx.tasks?.busy?.(id))) return "Storage"; const bot = live.get(id); return start && (bot?.currentWindow || bot?.pathfinder?.isMoving?.()) ? "something else (it is walking, or has a chest or menu open)" : null;
    }
    const idle = (id, start) => { const w = workOf(id, start); if (w) throw Object.assign(new Error(`That bot is busy with ${w} right now. Try again when it's done, or pick a bot that has nothing to do.`), { status: 409, code: "job" }); };
    const free = req => { if (service.busy(Number(req.params.id))) throw Object.assign(new Error("That bot is busy in the shop right now"), { status: 409 }); };
    const botOf = req => { const bot = live.get(Number(req.params.id)); if (!bot?.entity) throw Object.assign(new Error("That bot isn't in game"), { status: 409 }); return bot; };
    const handle = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const windowOf = bot => describe(bot.currentWindow);
    function waitWindow(bot, ms) {
      return new Promise(resolve => {
        const t = setTimeout(() => { bot.removeListener("windowOpen", on); resolve(false); }, ms);
        const on = () => { clearTimeout(t); resolve(true); };
        bot.once("windowOpen", on);
      });
    }
    ctx.http.get("/shop/:id/window", handle(req => windowOf(botOf(req))));
    // Everything the open window holds, panes and hidden texts too. Only looks.
    ctx.http.get("/shop/:id/raw", handle(req => { const w = botOf(req).currentWindow; if (!w) return { open: false }; return JSON.parse(JSON.stringify({ open: true, title: w.title, type: w.type, slots: w.slots.slice(0, w.inventoryStart ?? w.slots.length).map((i, slot) => i && { slot, name: i.name, count: i.count, customName: i.customName, components: i.components, nbt: i.nbt }).filter(Boolean) }, (_, v) => typeof v === "bigint" ? String(v) : v)); }));
    // One purchase somebody asks for by hand, for at most maxCost. The first one of an item is a single click.
    ctx.http.post("/shop/:id/buy", handle(async req => { botOf(req); idle(Number(req.params.id), true); const { item, count = 1, maxCost } = req.body || {}; if (!/^[a-z0-9_]+$/.test(item || "")) throw new Error("item must be an item's name, like stone"); if (!(Number(maxCost) > 0)) throw new Error("Say how much it may cost at most (maxCost)"); if (!(Number(count) >= 1 && Number(count) <= 2304)) throw new Error("count must be 1 to 2304"); const lines = [], r = await service.buy(Number(req.params.id), item, Number(count), { maxCost: Number(maxCost), purpose: "by hand", say: t => { if (lines[lines.length - 1] !== t) lines.push(t); } }); return { ...r, price: service.price(item), balance: await service.balance(Number(req.params.id)) }; }));
    ctx.http.post("/shop/:id/open", handle(async req => {
      free(req); const bot = botOf(req); if (!bot.currentWindow) idle(Number(req.params.id), true); const cmd = String(req.body?.command || "/shop");
      if (!/^\/[a-z]+( [a-z0-9_]+)?$/i.test(cmd)) throw new Error("Use a plain command such as /shop");
      if (bot.currentWindow) { try { bot.closeWindow(bot.currentWindow); } catch {} await wait(300); }
      await wait(turn(bot)); stamp(bot); const opened = waitWindow(bot, 6000);
      bot.chat(cmd);
      if (!(await opened)) throw new Error(`${cmd} opened no window within 6 s`);
      await wait(400);
      return windowOf(bot);
    }));
    ctx.http.post("/shop/:id/click", handle(async req => {
      free(req); const bot = botOf(req), w = bot.currentWindow, slot = Number(req.body?.slot), button = Number(req.body?.button || 0);
      if (!w) throw new Error("No window is open");
      if (!Number.isInteger(slot) || slot < 0 || slot >= (w.inventoryStart ?? w.slots.length)) throw new Error("slot must be a slot of the open window");
      // The caller says what it expects there, so a window that changed never gets the click.
      const it = w.slots[slot], expect = req.body?.expect;
      if (expect && (!it || (it.name !== expect && !plain(it.customName || it.displayName).toLowerCase().includes(String(expect).toLowerCase())))) throw new Error(`slot ${slot} holds ${it ? it.name : "nothing"}, not ${expect}`);
      ctx.log("info", `[shop] bot ${req.params.id} clicked slot ${slot} (${it?.name || "empty"}) of "${plain(w.title).trim()}"`);
      await bot.clickWindow(slot, button === 1 ? 1 : 0, 0);
      await wait(900);
      return windowOf(bot);
    }));
    ctx.http.post("/shop/:id/close", handle(async req => { free(req); const bot = botOf(req); if (bot.currentWindow) bot.closeWindow(bot.currentWindow); return { open: false }; }));

    // ---- The Shop page
    let reading = null;
    const view = () => { const st = service.state(); return { settings: mem.settings(), cannotSell: service.cannotSell(), state: { ...st, pages: mem.mine().pages || 0, cut: !!mem.mine().cut }, reading, bots: ctx.bots.list().map(b => ({ id: b.id, name: b.name, online: !!live.get(b.id)?.entity })),
      goods: Object.keys(mem.mine().goods).sort().map(item => { const p = mem.price(item); return { item, buy: p.sells ? p.buyEach : null, lot: p.lot, most: p.most, sell: p.sellEach || null, proven: p.proven, no: mem.refused(item, "buy")?.why || mem.refused(item, "sell")?.why || null }; }),
      stopped: Object.entries(mem.stops()).map(([id, s]) => ({ id: Number(id), name: ctx.bots.list().find(b => String(b.id) === id)?.name || `bot ${id}`, why: s.why, at: s.at })), page: mem.mine().page || null,
      purposes: Object.entries(mem.ledger()).map(([name, p]) => ({ name, spent: p.spent, earned: p.earned, last: p.last.slice(0, 5) })) }; };
    ctx.http.get("/shop", handle(() => view()));
    // After a purchase that wasn't as expected: somebody has looked at it.
    ctx.http.post("/shop/:id/allow", handle(req => { mem.release(Number(req.params.id)); ctx.log("info", `Shop: buying is allowed again for bot ${req.params.id}`); return view(); }));
    ctx.http.put("/shop/settings", handle(req => { mem.setSettings(req.body || {}); return view(); }));
    ctx.http.post("/shop/:id/read", handle(req => { const id = Number(req.params.id); botOf(req); idle(id, true); if (reading) throw Object.assign(new Error("A bot is reading the shop already"), { status: 409 }); reading = { bot: id, text: "opening the shop" };
      service.look(id, { force: true, check: () => idle(id), say: t => { if (reading) reading.text = t; } }).then(r => { reading = null; ctx.bots.notify?.(id, r.ok ? `Shop: read ${r.goods} things${r.partial ? ` so far. The rest comes next time${r.why ? ` (${r.why})` : ""}` : ""}` : `Shop: ${r.why}`, r.ok ? "info" : "alert"); }, e => { reading = null; ctx.bots.notify?.(id, `Shop: ${e.message}`, "alert"); }); return view(); }));
  },
  shutdown() { live.clear(); if (globalThis.TorikBotShared?.shop) delete globalThis.TorikBotShared.shop; }
};
