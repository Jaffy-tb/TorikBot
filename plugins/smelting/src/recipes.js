// Furnace recipes and fuels. kinds: which blocks can smelt it.
//   furnace = any furnace; blast_furnace = ores, raw metal, metal gear; smoker = food.
// Every smelt is 1 input -> 1 output. A furnace takes 10 s an item, the other two 5 s.
const ALL = ["furnace", "blast_furnace", "smoker"];
const ORE = ["furnace", "blast_furnace"];
const FOOD = ["furnace", "smoker"];
const ONLY = ["furnace"];
const list = [];
const add = (input, output, kinds) => list.push({ input, output, kinds });

// Ores and raw metal (blast furnace too)
for (const [o, out] of [["iron", "iron_ingot"], ["gold", "gold_ingot"], ["copper", "copper_ingot"], ["coal", "coal"], ["diamond", "diamond"],
  ["emerald", "emerald"], ["lapis", "lapis_lazuli"], ["redstone", "redstone"]]) {
  add(`${o}_ore`, out, ORE); add(`deepslate_${o}_ore`, out, ORE);
}
add("raw_iron", "iron_ingot", ORE); add("raw_gold", "gold_ingot", ORE); add("raw_copper", "copper_ingot", ORE);
add("nether_gold_ore", "gold_ingot", ORE); add("nether_quartz_ore", "quartz", ORE); add("ancient_debris", "netherite_scrap", ORE);
// Iron and gold gear -> nuggets (blast furnace too)
for (const g of ["sword", "pickaxe", "axe", "shovel", "hoe", "helmet", "chestplate", "leggings", "boots", "horse_armor"]) {
  add(`iron_${g}`, "iron_nugget", ORE); add(`golden_${g}`, "gold_nugget", ORE);
}
for (const g of ["helmet", "chestplate", "leggings", "boots"]) add(`chainmail_${g}`, "iron_nugget", ORE);
// Food (smoker too)
for (const [i, o] of [["beef", "cooked_beef"], ["porkchop", "cooked_porkchop"], ["chicken", "cooked_chicken"], ["mutton", "cooked_mutton"],
  ["rabbit", "cooked_rabbit"], ["cod", "cooked_cod"], ["salmon", "cooked_salmon"], ["potato", "baked_potato"], ["kelp", "dried_kelp"]]) add(i, o, FOOD);
// Furnace only
for (const [i, o] of [["sand", "glass"], ["red_sand", "glass"], ["cobblestone", "stone"], ["stone", "smooth_stone"],
  ["sandstone", "smooth_sandstone"], ["red_sandstone", "smooth_red_sandstone"], ["quartz_block", "smooth_quartz"], ["clay_ball", "brick"],
  ["clay", "terracotta"], ["netherrack", "nether_brick"], ["cactus", "green_dye"], ["sea_pickle", "lime_dye"], ["wet_sponge", "sponge"],
  ["chorus_fruit", "popped_chorus_fruit"], ["basalt", "smooth_basalt"], ["cobbled_deepslate", "deepslate"], ["stone_bricks", "cracked_stone_bricks"],
  ["nether_bricks", "cracked_nether_bricks"], ["deepslate_bricks", "cracked_deepslate_bricks"], ["deepslate_tiles", "cracked_deepslate_tiles"],
  ["polished_blackstone_bricks", "cracked_polished_blackstone_bricks"], ["resin_clump", "resin_brick"]]) add(i, o, ONLY);
for (const c of ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"])
  add(`${c}_terracotta`, `${c}_glazed_terracotta`, ONLY);
const WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"];
for (const w of WOODS) for (const n of [`${w}_log`, `${w}_wood`, `stripped_${w}_log`, `stripped_${w}_wood`]) add(n, "charcoal", ONLY);

// Fuels: key -> item names and how many items one of them smelts.
const FUELS = {
  coal: { label: "Coal", names: ["coal"], per: 8 },
  charcoal: { label: "Charcoal", names: ["charcoal"], per: 8 },
  coal_block: { label: "Block of coal", names: ["coal_block"], per: 80 },
  blaze_rod: { label: "Blaze rod", names: ["blaze_rod"], per: 12 },
  dried_kelp_block: { label: "Dried kelp block", names: ["dried_kelp_block"], per: 20 },
  planks: { label: "Any planks", names: [...WOODS, "bamboo"].map(w => `${w}_planks`), per: 1.5 },
  logs: { label: "Any logs", names: WOODS.flatMap(w => [`${w}_log`, `stripped_${w}_log`]), per: 1.5 }
};
const FUEL_KEYS = Object.keys(FUELS);
const perFuel = name => { for (const f of Object.values(FUELS)) if (f.names.includes(name)) return f.per; return name === "lava_bucket" ? 100 : 0; };

let custom = [];
// Extra recipes from the settings page (for server items this list doesn't know).
function setCustom(rows) { custom = (rows || []).filter(r => r && r.input && r.output).map(r => ({ input: r.input, output: r.output, kinds: (r.kinds || ONLY).filter(k => ALL.includes(k)), custom: true })); }
function all() { return [...list, ...custom.filter(c => !list.some(r => r.input === c.input))]; }
function byInput(input) { return all().find(r => r.input === input) || null; }
function byOutput(output) { return all().filter(r => r.output === output); }
const SECONDS = { furnace: 10, blast_furnace: 5, smoker: 5 };
module.exports = { all, byInput, byOutput, FUELS, FUEL_KEYS, perFuel, setCustom, KINDS: ALL, SECONDS };
