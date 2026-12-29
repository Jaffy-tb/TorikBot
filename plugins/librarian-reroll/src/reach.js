// Which storage a bot may use for a hall. Chests are saved without their world, so distance alone would
// let a hall in the End take from chests in the overworld at the same coordinates.
const { ask } = require("./util");
const world = d => String(d || "").replace(/^minecraft:/, "");

// -> { api, main } or null. main: the chest list and Crafting of the main storage belong to it.
//   of:        TorikBotShared.storages.of(id): the storage of a base on its own, which the bot belongs to
//   storageIn: the world the main storage's bot was last seen in (null: never seen; then the overworld)
function storageFor({ bot, id, hall, shared, storageIn }) {
  const own = ask(() => shared.storages?.of?.(id)); if (own) return { api: own, main: false };
  if (ask(() => bot.torikAlone?.(), false)) return null;   // on its own, and its base has no storage yet
  return world(storageIn || "overworld") === world(hall.dimension) ? { api: shared.storage || null, main: true } : null;
}
module.exports = { storageFor, world };
