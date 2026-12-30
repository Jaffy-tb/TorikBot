// Every container any bot opens, with its title and what's in it when it closes.
// The owner (2026-12-15): whenever ANY bot takes books out of the enchantment chests, the
// librarian's numbers must stay right. Core installs this on every connection (session.js),
// so plugins see every chest without each one reporting it:
//   TorikBotLib.containers.on("closed", e => ...)
//   e = { bot, botId, pos: {x,y,z}, block, title, slots, used, items, openedUsed, openedItems }
// "opened" fires too (same fields, contents at open). Listener errors are swallowed.
const { EventEmitter } = require("events");
const { titleText } = require("./chest-title");
const hub = new EventEmitter();
hub.setMaxListeners(100);

function contents(w) {
  const items = []; let used = 0;
  const top = w.inventoryStart ?? 0;
  for (let s = 0; s < top; s++) { const it = w.slots[s]; if (it) { used++; items.push(it); } }
  return { slots: top, used, items };
}
function emit(name, e) {
  for (const fn of hub.listeners(name)) { try { fn(e); } catch {} }
}
function install(bot, botId) {
  if (!bot || bot.__containersWatch) return;
  // rc.80: session.js installs this right after createBot, before Mineflayer has added openBlock,
  // so it gave up on every connection and no plugin ever saw a chest close. Wait for it.
  if (typeof bot.openBlock !== "function") { bot.once?.("inject_allowed", () => { if (typeof bot.openBlock === "function") install(bot, botId); }); return; }
  bot.__containersWatch = true;
  const open = new Map();   // window -> info at open
  const orig = bot.openBlock;
  bot.openBlock = async function (block, ...rest) {
    const w = await orig.call(this, block, ...rest);
    try {
      if (w && block?.position && !open.has(w)) {
        const at = contents(w);
        const info = { bot, botId, pos: { x: block.position.x, y: block.position.y, z: block.position.z }, block: block.name, title: titleText(w.title) ?? null, openedUsed: at.used, openedItems: at.items.map(i => ({ ...i })) };
        open.set(w, info);
        emit("opened", { ...info, ...at });
      }
    } catch {}
    return w;
  };
  bot.on("windowClose", w => {
    const info = w && open.get(w);
    if (!info) return;
    open.delete(w);
    try { emit("closed", { ...info, ...contents(w) }); } catch {}
  });
}
// Bots of the main base in another thread (threads/group.js): what they close goes to the main program as
// well, without the bot itself. Only what listeners read of an item.
const plain = i => ({ slot: i.slot, type: i.type, name: i.name, displayName: i.displayName, count: i.count, metadata: i.metadata, components: i.components, removedComponents: i.removedComponents, nbt: i.nbt, customName: i.customName });
const forOthers = ({ bot, items, openedItems, ...e }) => ({ ...e, items: (items || []).map(plain), openedItems: (openedItems || []).map(plain) });
const fromOthers = e => emit("closed", { ...e, bot: null, far: true });
module.exports = { forOthers, fromOthers, install, on: (name, fn) => { hub.on(name, fn); return () => hub.off(name, fn); }, off: (name, fn) => hub.off(name, fn) };
