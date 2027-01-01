// What a bot may put into the dumpchest when its bag gets too full to trade, and
// what to say when it can't. The live trader's bag filled up with papers, bows and rotten flesh
// that came off mobs: it couldn't take logs or craft sticks any more, and every run failed with
// "No stick in the storage network" (rules: the Trading plugin's, 1.4.23). Drop inventory keeps bows and food, so its trips didn't help.
const inv = require("./inventory");
// Gear and what other plugins use in an emergency: stays with the bot.
const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots|shulker_box|_harness)$|^(shears|flint_and_steel|trident|mace|shield|elytra|totem_of_undying|fishing_rod|brush|spyglass|firework_rocket|ender_pearl|water_bucket)$|_spear$/;
// A skeleton drops one after the other: the bot keeps one of each.
const ONE = new Set(["bow", "crossbow"]);
// Food no bot eats (Auto eat calls it risky).
const BAD_FOOD = new Set(["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish"]);
const isWood = n => /_planks$/.test(n) || /_(log|stem)$/.test(n);

// rules: { needs(item) → true for what this bot trades or crafts with, foods: registry.foodsByName }
// Anything with a name, lore, enchantment or data of its own stays: it may be worth something.
function spare(item, { needs = () => false, foods = {} } = {}) {
  if (!item || !inv.plain(item) || GEAR.test(item.name) || needs(item)) return false;
  return !foods?.[item.name] || BAD_FOOD.has(item.name);
}
// Which of these slots hold something the bot can do without. at(slot) → item.
function spareSlots(slots, at, rules) {
  const kept = new Set(slots.map(at).filter(i => i && ONE.has(i.name) && !spare(i, rules)).map(i => i.name));
  return slots.filter(s => {
    const it = at(s);
    if (!spare(it, rules)) return false;
    if (!ONE.has(it.name) || kept.has(it.name)) return true;
    kept.add(it.name); return false;
  });
}
// "14 slots of paper with its own name or data, 6 of bow": what fills these stacks, most slots first.
function describe(items, max = 5) {
  const by = new Map();
  for (const i of items) { const k = `${i.name.replace(/_/g, " ")}${inv.plain(i) ? "" : " with its own name or data"}`; by.set(k, (by.get(k) || 0) + 1); }
  const list = [...by].sort((a, b) => b[1] - a[1]), rest = list.slice(max).reduce((n, e) => n + e[1], 0);
  return [...list.slice(0, max).map(([k, n], i) => `${n}${i ? "" : ` slot${n === 1 ? "" : "s"}`} of ${k}`), ...(rest ? [`${rest} of other things`] : [])].join(", ");
}
module.exports = { spare, spareSlots, describe, isWood };
