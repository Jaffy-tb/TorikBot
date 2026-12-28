// Items the bot throws away while fishing (the "junk list" on the Fishing page).
const wait = ms => new Promise(r => setTimeout(r, ms));
const COMMON = ["leather_boots", "leather", "rotten_flesh", "bowl", "stick", "string", "lily_pad", "bone", "ink_sac", "tripwire_hook", "potion"];
const PROTECTED = new Set(["fishing_rod"]);

// "minecraft:Leather_Boots" -> "leather_boots". Throws on anything else.
function normalize(id) {
  const v = String(id).trim().toLowerCase().replace(/^minecraft:/, "");
  if (!/^[a-z0-9_]{1,64}$/.test(v)) throw new Error(`"${id}" isn't a Minecraft item ID (like minecraft:rotten_flesh)`);
  if (PROTECTED.has(v)) throw new Error("The fishing rod can't be on the junk list");
  return v;
}
const junkIn = (bot, list) => {
  const set = new Set(list);
  return bot.inventory.items().filter(i => set.has(i.name) && !PROTECTED.has(i.name) && i !== bot.heldItem);
};
// Looks at the water and throws every junk stack. Returns how many items went.
async function tossJunk(bot, list, water) {
  const items = junkIn(bot, list);
  if (!items.length) return 0;
  if (water) await bot.lookAt(water.offset(0.5, 1, 0.5), true);
  let n = 0;
  for (const item of items) { const c = item.count; await bot.tossStack(item); n += c; await require("./core-lib").pace(bot, "click", 150); }
  return n;
}
module.exports = { COMMON, normalize, junkIn, tossJunk };
