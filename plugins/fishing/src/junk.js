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
// 1.6.3: only ordinary items are junk. One with a name, lore, enchantments or data of its own (a server's
// key can be a stick or paper with a name) can't be replaced, so it always stays. Wear and a plain
// water bottle, which fishing gives, don't count as data.
const WATER = 0;   // "minecraft:water" in the game's list of potions
const plainWater = c => { const d = c?.data || {}; return String(c?.type).replace(/^minecraft:/, "") === "potion_contents" && d.potionId === WATER && d.customColor == null && !d.customEffects?.length && !d.customName; };
const OLD_DATA = { Damage: () => true, RepairCost: () => true, Potion: v => v?.value === "minecraft:water" };   // servers before 1.20.5
function ordinary(item) {
  if (!item || item.customName || item.removedComponents?.length) return false;
  if (item.nbt && !Array.isArray(item.components)) return Object.entries(item.nbt.value || {}).every(([k, v]) => Object.hasOwn(OLD_DATA, k) && OLD_DATA[k](v));
  const { plain } = require("./core-lib")("clicks");
  if (item.name === "potion" && item.components?.some(plainWater)) return plain({ components: item.components.filter(c => !plainWater(c)) });
  return plain(item);
}
const isJunk = (bot, set, i) => !!i && set.has(i.name) && !PROTECTED.has(i.name) && i !== bot.heldItem && ordinary(i);
const junkIn = (bot, list) => {
  const set = new Set(list);
  return bot.inventory.items().filter(i => isJunk(bot, set, i));
};
// Looks at the water and throws every junk stack. Returns how many items went.
async function tossJunk(bot, list, water) {
  const items = junkIn(bot, list), set = new Set(list);
  if (!items.length) return 0;
  if (water) await bot.lookAt(water.offset(0.5, 1, 0.5), true);
  let n = 0;
  for (const item of items) {
    // Right before the throw the slot is looked at again: by now it can hold something else.
    const now = bot.inventory.slots[item.slot];
    if (!isJunk(bot, set, now) || now.name !== item.name) continue;
    const c = now.count; await bot.tossStack(now); n += c; await require("./core-lib").pace(bot, "click", 150);
  }
  return n;
}
module.exports = { COMMON, normalize, ordinary, junkIn, tossJunk };
