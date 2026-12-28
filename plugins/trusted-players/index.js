// TorikBot trusted-players plugin.
// - Keeps a list of trusted players (Trusted players page).
// - Every bot auto-accepts /tpa requests from trusted players.
// - Every bot posts an alert in its console when an UNtrusted player enters render
//   distance; trusted players come and go silently.
const store = require("./src/store");
const watcher = require("./src/watcher");
const routes = require("./src/routes");

module.exports = {
  name: "trusted-players",
  description: "Auto-accepts /tpa from trusted players and alerts you when untrusted players come near a bot.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    // Every TorikBot bot is trusted automatically (setting on by default), tagged "bot":
    // all accounts now, new ones when the list is looked at, and each bot's real in-game
    // name when it logs in.
    const syncBots = () => { try { const n = s.addBots(ctx.bots.list().map(b => b.username)); if (n) ctx.log("info", `Trusted players: added ${n} bot${n > 1 ? "s" : ""}`); } catch (e) { ctx.log("warn", `Trusted players: couldn't add the bots: ${e.message}`); } };
    syncBots();
    routes.mount(ctx.http, s, syncBots);
    ctx.bots.onConnect((bot, info) => {
      const mine = () => { syncBots(); if (bot.username) s.addBots([bot.username]); };
      if (bot.username) mine(); else bot.once("login", mine);
    });
    ctx.bots.onConnect((bot, info) => watcher.attach(bot, info, {
      isTrusted: s.isTrusted, config: s.config, notify: ctx.bots.notify, log: ctx.log
    }));
  }
};
