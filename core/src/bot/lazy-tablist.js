"use strict";
// rc.106: the tab list's header and footer become chat messages only when something reads them.
// Mineflayer's own tablist plugin turned every header/footer update into chat message objects for
// every bot as it arrived. The server changes its tab header all the time, so that was 0.6-0.9% of all
// busy time in the 12-27 profiles, and nothing in TorikBot reads it. bot.tablist.header and .footer
// still give what Mineflayer's plugin gives (the same parsing, done on the first read after an
// update), so a plugin that reads them sees no difference. session.js passes this to createBot as
// plugins.tablist, which takes the place of Mineflayer's own (its loader skips a built-in plugin
// whose name is given a function).
const escapeValueNewlines = str => str.replace(/(": *"(?:\\"|[^"])+")/g, (_, match) => match.replace(/\n/g, "\\n"));
const stats = { updates: 0, parsed: 0 };

function lazyTablist(bot) {
  let Chat = null;
  const chat = () => Chat || (Chat = require("prismarine-chat")(bot.registry));
  const nbt = () => bot.supportFeature("chatPacketsUseNbtComponents");   // 1.20.3+
  const parse = raw => { stats.parsed++; return chat().fromNotch(nbt() ? raw : escapeValueNewlines(raw)); };
  function slot() {
    let pending = false, raw, value = null;
    return {
      put(r) { pending = true; raw = r; },
      get() {
        if (pending) { pending = false; const r = raw; raw = undefined; value = parse(r); }
        return value || (value = new (chat())(""));
      },
      set(v) { pending = false; raw = undefined; value = v; }
    };
  }
  const header = slot(), footer = slot(), tablist = {};
  Object.defineProperty(tablist, "header", { enumerable: true, configurable: true, get: header.get, set: header.set });
  Object.defineProperty(tablist, "footer", { enumerable: true, configurable: true, get: footer.get, set: footer.set });
  bot.tablist = tablist;
  bot._client.on("playerlist_header", packet => {
    stats.updates++;
    // Something put an object of its own in bot.tablist: that one is updated at once, as Mineflayer does.
    const put = bot.tablist === tablist ? (s, key, r) => s.put(r) : (s, key, r) => { bot.tablist[key] = parse(r); };
    if (nbt()) { put(header, "header", packet.header); put(footer, "footer", packet.footer); return; }
    if (packet.header) put(header, "header", packet.header);
    if (packet.footer) put(footer, "footer", packet.footer);
  });
}

module.exports = { lazyTablist, stats };
