// TorikBot shop plugin 0.1.0: read the server's /shop GUI for a bot and click its slots, so
// prices can be looked up from the dashboard API. It has no buying logic of its own: every
// click is one the caller asks for. Automatic buying (with a daily limit and a minimum
// balance) comes later, once the owner has agreed to spending the bots' in-game money.
const { plain, describe } = require("./src/text");
const live = new Map();

module.exports = {
  name: "shop",
  description: "Server shop: open /shop, read the window and click slots to browse (no automatic buying).",
  apiVersion: 1,
  init(ctx) {
    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      bot.once("end", () => { if (live.get(b.id) === bot) live.delete(b.id); });
    });
    const botOf = req => { const bot = live.get(Number(req.params.id)); if (!bot?.entity) throw Object.assign(new Error("That bot isn't in game"), { status: 409 }); return bot; };
    const handle = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const view = bot => describe(bot.currentWindow);
    function waitWindow(bot, ms) {
      return new Promise(resolve => {
        const t = setTimeout(() => { bot.removeListener("windowOpen", on); resolve(false); }, ms);
        const on = () => { clearTimeout(t); resolve(true); };
        bot.once("windowOpen", on);
      });
    }
    ctx.http.get("/shop/:id/window", handle(req => view(botOf(req))));
    ctx.http.post("/shop/:id/open", handle(async req => {
      const bot = botOf(req), cmd = String(req.body?.command || "/shop");
      if (!/^\/[a-z]+( [a-z0-9_]+)?$/i.test(cmd)) throw new Error("Use a plain command such as /shop");
      if (bot.currentWindow) { try { bot.closeWindow(bot.currentWindow); } catch {} await wait(300); }
      const opened = waitWindow(bot, 6000);
      bot.chat(cmd);
      if (!(await opened)) throw new Error(`${cmd} opened no window within 6 s`);
      await wait(400);
      return view(bot);
    }));
    ctx.http.post("/shop/:id/click", handle(async req => {
      const bot = botOf(req), w = bot.currentWindow, slot = Number(req.body?.slot), button = Number(req.body?.button || 0);
      if (!w) throw new Error("No window is open");
      if (!Number.isInteger(slot) || slot < 0 || slot >= (w.inventoryStart ?? w.slots.length)) throw new Error("slot must be a slot of the open window");
      // The caller says what it expects there, so a window that changed never gets the click.
      const it = w.slots[slot], expect = req.body?.expect;
      if (expect && (!it || (it.name !== expect && !plain(it.customName || it.displayName).toLowerCase().includes(String(expect).toLowerCase())))) throw new Error(`slot ${slot} holds ${it ? it.name : "nothing"}, not ${expect}`);
      ctx.log("info", `[shop] bot ${req.params.id} clicked slot ${slot} (${it?.name || "empty"}) of "${plain(w.title).trim()}"`);
      await bot.clickWindow(slot, button === 1 ? 1 : 0, 0);
      await wait(900);
      return view(bot);
    }));
    ctx.http.post("/shop/:id/close", handle(async req => { const bot = botOf(req); if (bot.currentWindow) bot.closeWindow(bot.currentWindow); return { open: false }; }));
  },
  shutdown() { live.clear(); }
};
