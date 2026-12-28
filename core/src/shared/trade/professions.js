// Shared by the trading and librarian plugins (core/src/shared/trade, via ctx.lib.trade).
// Villager professions and the usual "give X, get emeralds" trades of each.
// The registry order below is the game's villager_profession registry order (unchanged
// since 1.14); entity metadata sends the profession as an index into it.
const ORDER = ["none", "armorer", "butcher", "cartographer", "cleric", "farmer", "fisherman", "fletcher",
  "leatherworker", "librarian", "mason", "nitwit", "shepherd", "toolsmith", "weaponsmith"];

// Suggestions for the settings page. The real price always comes from the villager.
const EMERALD_TRADES = {
  armorer: ["coal", "iron_ingot", "lava_bucket", "diamond"],
  butcher: ["chicken", "porkchop", "rabbit", "coal", "mutton", "beef", "dried_kelp_block", "sweet_berries"],
  cartographer: ["paper", "glass_pane", "compass"],
  cleric: ["rotten_flesh", "gold_ingot", "rabbit_foot", "turtle_scute", "glass_bottle", "nether_wart"],
  farmer: ["wheat", "potato", "carrot", "beetroot", "pumpkin", "melon"],
  fisherman: ["string", "coal", "cod", "salmon", "tropical_fish", "pufferfish"],
  fletcher: ["stick", "flint", "string", "feather", "tripwire_hook"],
  leatherworker: ["leather", "flint", "rabbit_hide", "turtle_scute"],
  librarian: ["paper", "book", "ink_sac", "writable_book"],
  mason: ["clay_ball", "stone", "granite", "andesite", "diorite", "quartz"],
  shepherd: ["white_wool", "brown_wool", "black_wool", "gray_wool", "white_dye", "gray_dye", "black_dye", "light_blue_dye", "lime_dye"],
  toolsmith: ["coal", "iron_ingot", "flint", "diamond"],
  weaponsmith: ["coal", "iron_ingot", "flint", "diamond"]
};
const PROFESSIONS = Object.keys(EMERALD_TRADES);

const strip = v => String(v ?? "").toLowerCase().replace(/^minecraft:/, "");
// A profession from villager_data: a registry index, a name, or an { id/name } holder.
function professionName(v) {
  if (v == null) return null;
  if (typeof v === "number") return ORDER[v] || `profession #${v}`;
  if (typeof v === "string") return /^\d+$/.test(v) ? professionName(Number(v)) : strip(v);
  if (typeof v === "object") return professionName(v.name ?? v.id ?? v.value ?? null);
  return null;
}
// The villager's profession from its entity metadata, or null if the bot can't tell.
function villagerProfession(entity) {
  const md = entity?.metadata;
  if (!md) return null;
  for (const v of Object.values(md)) {
    if (v && typeof v === "object" && ("villagerProfession" in v || "profession" in v)) return professionName(v.villagerProfession ?? v.profession);
  }
  return null;
}
function villagerLevel(entity) {
  for (const v of Object.values(entity?.metadata || {})) if (v && typeof v === "object" && "level" in v && ("villagerProfession" in v || "profession" in v)) return Number(v.level) || null;
  return null;
}
module.exports = { ORDER, EMERALD_TRADES, PROFESSIONS, professionName, villagerProfession, villagerLevel };
