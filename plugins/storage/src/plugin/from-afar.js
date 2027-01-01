// The main storage for bots in another thread (storage 1.29.10, core threads/hub.js). Everything that
// changes the storage stays with the main program: its task queue, its bots, what the index says. Bots in a
// thread read the same index in the same database, open the chests themselves as any other bot does, and
// what a chest holds when they close it goes to the main program, which enters it.
const bridge = require('../host/bridge');

// In the main program.
function hear(ctx) {
  ctx.threads?.on('chest', ({ id, rows, boxes, by }) => {
    // As it is now: something else may have taken the place of this plugin's own.
    try { bridge.shared().storage.reportRows(id, rows, boxes, { by }); } catch (e) { ctx.log('warn', `What ${by} left in chest #${id} could not be entered: ${e.message}`); }
  });
}
// A packed box that a storage bot broke and none of the main program's bots has:
// { id, name, storageBot, sentHome } of the bot in a thread that has it, or null.
async function whoHas(name, expect, what) {
  const t = bridge.get().threads; if (!t?.several || t.inThread) return null;
  return await t.ask('box', { name, expect: { name: expect.name, count: expect.count }, what }, 1500);
}

// In a thread.
function install(ctx) {
  const own = require('./shared'), index = require('../storage/inventory-index');
  require('../storage/roster').install(ctx.bots);
  ctx.threads.answer('box', ({ name, expect, what }) => {
    const u = require('../automation/shulker-unpack'), { holder } = u.whoHas(null, name, expect);
    return holder ? { ...holder, sentHome: !holder.storageBot && u.askHome(holder, what) } : null;
  });
  // The same rules as in the main program: the items an open window shows.
  function reportContents(chestId, items, { by = 'plugin', registry = null } = {}) {
    if (!Array.isArray(items)) throw Error("items must be the open window's container items");
    if (!require('../storage/chest-registry').list().some(c => c.id === Number(chestId))) throw Error(`Chest #${chestId} is not registered`);
    ctx.threads.tell('chest', { id: Number(chestId), by, ...index.describeRows(items.filter(own.inChest), registry || items[0]?.registry || null) });
    return { chest: Number(chestId), removed: {}, added: {} };
  }
  const { version, customKeys, plainItem, stock, totals, sources, boxedSources, bringToChests, dropoffChest, didntOpen, opened } = own;
  bridge.shared().storage = Object.freeze({ version, customKeys, fromAfar: true, reportContents, plainItem, stock, totals, sources, boxedSources, bringToChests, dropoffChest, didntOpen, opened });
}
module.exports = { hear, whoHas, install };
