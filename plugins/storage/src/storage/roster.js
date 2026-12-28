// Every bot's live connection (storage 1.26.12), filled from the core's onConnect hook. Used to
// tell which bot picked up a packed shulker box the storage bot broke but couldn't pick up.
const live = new Map();
let api = null;
function install(bots) {
  api = bots || null;
  bots?.onConnect?.((bot, { id, name } = {}) => {
    live.set(id, { bot, id, name: name || bot?.username || null });
    bot?.once?.('end', () => { if (live.get(id)?.bot === bot) live.delete(id); });
  });
}
const others = self => [...live.values()].filter(x => x.bot && x.bot !== self && x.bot.inventory);
const isStorageBot = id => { try { return !!api?.isStorageBot?.(id); } catch { return false; } };
function reset() { live.clear(); api = null; }
module.exports = { install, others, isStorageBot, reset };
