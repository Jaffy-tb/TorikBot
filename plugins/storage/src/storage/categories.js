// Item categories: similar items share Storage chests. A chest belongs to the
// category that fills most of its slots. Rules are checked top to bottom on the
// Minecraft item id (without "minecraft:"); the first match wins.
const WOODS = "(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)";
const RULES = [
  ["Shulkers & containers", /(shulker_box|^chest$|^trapped_chest$|^barrel$|bundle$|^ender_chest$)/],
  ["Armor", /(_helmet|_chestplate|_leggings|_boots|^elytra$|horse_armor|^wolf_armor$)/],
  ["Tools & weapons", /(_sword|_pickaxe|_axe|_shovel|_hoe|^bow$|^crossbow$|^trident$|^shield$|^fishing_rod$|^shears$|^flint_and_steel$|^mace$|arrow$|^spyglass$|^brush$|^compass$|^recovery_compass$|^clock$|^lead$|^name_tag$|^totem_of_undying$)/],
  ["Transport", /(_boat$|_raft$|chest_boat$|chest_raft$|^saddle$|minecart$|_rail$|^rail$|^carrot_on_a_stick$|^warped_fungus_on_a_stick$)/],
  ["Potions & enchanting", /(potion$|^enchanted_book$|^experience_bottle$|^book$|^writable_book$|^written_book$|^bookshelf$|^chiseled_bookshelf$|^enchanting_table$|^brewing_stand$|^cauldron$|^glistering_melon_slice$|^fermented_spider_eye$|^nether_star$|^dragon_breath$|^glass_bottle$|^anvil$|^chipped_anvil$|^damaged_anvil$|^beacon$|^conduit$|_banner_pattern$|_pottery_sherd$|_smithing_template$)/],
  ["Food", /^(cooked_)?(beef|porkchop|chicken|mutton|rabbit|cod|salmon)$|(^apple$|^golden_apple$|^enchanted_golden_apple$|^bread$|^baked_potato$|^potato$|^poisonous_potato$|^carrot$|^golden_carrot$|^melon_slice$|^cookie$|_pie$|_stew$|_soup$|^cake$|_berries$|^beetroot$|^dried_kelp$|^honey_bottle$|^chorus_fruit$|^tropical_fish$|^pufferfish$|^sugar$)/],
  ["Ores & minerals", /(_ore$|^raw_(iron|gold|copper)(_block)?$|_ingot$|_nugget$|^diamond$|^emerald$|^coal$|^charcoal$|^lapis_lazuli$|^quartz$|^amethyst_shard$|^netherite_scrap$|^ancient_debris$|^(iron|gold|diamond|emerald|lapis|copper|netherite|coal)_block$|^flint$|^glowstone_dust$|^echo_shard$)/],
  ["Redstone", /(redstone|repeater$|comparator$|piston$|^observer$|^hopper$|^dropper$|^dispenser$|^lever$|_button$|pressure_plate$|tripwire_hook$|daylight_detector$|^target$|^note_block$|^jukebox$|sculk_sensor$|^tnt$|^lightning_rod$|^crafter$|^slime_block$|^honey_block$|^redstone_lamp$|^iron_door$|^iron_trapdoor$)/],
  ["Wood", new RegExp(`^(stripped_)?${WOODS}_(planks|log|wood|slab|stairs|fence|fence_gate|door|trapdoor|sign|hanging_sign|stem|hyphae|mosaic|mosaic_slab|mosaic_stairs|block)$|^stick$|^ladder$|^crafting_table$|^bamboo$|^scaffolding$`)],
  ["Glass, wool & dyes", /(glass|_wool$|^wool$|_carpet$|_dye$|_banner$|_bed$|candle$|^painting$|^item_frame$|^glow_item_frame$)/],
  ["Dirt, sand & gravel", /^(dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|dirt_path|farmland|sand|red_sand|gravel|clay|clay_ball|soul_sand|soul_soil|snow|snow_block|snowball|ice|packed_ice|blue_ice|mud|muddy_mangrove_roots|suspicious_sand|suspicious_gravel)$/],
  ["Stone & building", /(stone|cobble|deepslate|granite|diorite|andesite|tuff|calcite|brick|blackstone|basalt|prismarine$|prismarine_(slab|stairs|wall|bricks)|purpur|terracotta|concrete|^quartz_|^smooth_quartz|obsidian|netherrack|^nether_brick|^magma_block$|_wall$|_slab$|_stairs$|^dripstone_block$|^pointed_dripstone$|^amethyst_block$|copper|^bone_block$|^sea_lantern$|^glowstone$|^shroomlight$|^lodestone$|^sponge$|^wet_sponge$|^furnace$|^blast_furnace$|^smoker$|^stonecutter$|^grindstone$|^lantern$|^soul_lantern$|torch$|^campfire$|^soul_campfire$|^chain$|^iron_bars$)/],
  ["Plants & farming", /(seeds$|^wheat$|sapling$|leaves$|flower|tulip$|^poppy$|^dandelion$|orchid$|^allium$|^azure_bluet$|daisy$|^cornflower$|lily|^rose_bush$|^peony$|^lilac$|^sunflower$|fern$|^short_grass$|^tall_grass$|vine|kelp$|^sugar_cane$|^cactus$|pumpkin|^melon$|mushroom|^cocoa_beans$|^nether_wart|^bone_meal$|moss|azalea|dripleaf|^sea_pickle$|^hay_block$|propagule$|roots$|fungus$|^spore_blossom$|^lily_pad$|^seagrass$|^wither_rose$|^torchflower$|^pitcher_plant$|^beehive$|^bee_nest$|^composter$)/],
  ["Mob drops", /^(rotten_flesh|bone|string|spider_eye|gunpowder|ender_pearl|ender_eye|blaze_rod|blaze_powder|slime_ball|leather|feather|ink_sac|glow_ink_sac|ghast_tear|magma_cream|phantom_membrane|shulker_shell|egg|rabbit_hide|rabbit_foot|turtle_scute|armadillo_scute|scute|prismarine_shard|prismarine_crystals|nautilus_shell|heart_of_the_sea|breeze_rod|honeycomb|goat_horn|dragon_egg|wither_skeleton_skull|skeleton_skull|zombie_head|creeper_head|player_head|piglin_head|dragon_head)$|_spawn_egg$/]
];
const MISC = "Miscellaneous";
const NAMES = [...RULES.map(r => r[0]), MISC];

// Optional finer groups, set on the Organize page (settings key storage_sort_options).
// All off by default. Each one splits the groups above further.
const OPTIONS = {
  perItem: "Each item type gets its own chest",
  similarNames: "Building blocks with similar names share chests (all wool, all stairs, all planks…). Food, tools and other items stay in their normal groups",
  splitArmor: "Split armor by piece (helmets, chestplates, leggings, boots)",
  toolsWeapons: "Keep tools and weapons apart",
  meleeRanged: "Split weapons into melee and ranged",
  toolTypes: "Give each tool type its own chests (pickaxes, axes, shovels, hoes)"
};
const DEFAULT_OPTIONS = Object.fromEntries(Object.keys(OPTIONS).map(k => [k, false]));
let current = null;
function loadOptions() {
  try {
    const raw = require("../host/database").prepare("SELECT value FROM settings WHERE key='storage_sort_options'").get()?.value;
    return { ...DEFAULT_OPTIONS, ...(raw ? JSON.parse(raw) : {}) };
  } catch { return { ...DEFAULT_OPTIONS }; }
}
function options() { return current || (current = loadOptions()); }
function setOptions(input = {}) {
  const next = { ...options() };
  for (const k of Object.keys(OPTIONS)) if (input[k] !== undefined) next[k] = !!input[k];
  require("../host/database").prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('storage_sort_options',?)").run(JSON.stringify(next));
  current = next; cache.clear();
  return next;
}
// For tests: use these options without touching the database.
function useOptions(o) { current = o ? { ...DEFAULT_OPTIONS, ...o } : null; cache.clear(); }

const title = s => s.split("_").filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(" ");
const ARMOR = [["Helmets", /_helmet$|^turtle_helmet$/], ["Chestplates", /_chestplate$/], ["Leggings", /_leggings$/], ["Boots", /_boots$/]];
const TOOL_TYPES = [["Pickaxes", /_pickaxe$/], ["Axes", /_axe$/], ["Shovels", /_shovel$/], ["Hoes", /_hoe$/]];
const MELEE = /(_sword$|^mace$|^trident$)/, RANGED = /(^bow$|^crossbow$|arrow$)/, COMBAT = /(^shield$|^totem_of_undying$)/;
const TOOLISH = /(_pickaxe|_axe|_shovel|_hoe)$/;
// Words that say nothing about what an item is ("block" in "iron_block").
const FILLER = new Set(["block", "the", "of", "and", "on", "a"]);

function refine(id, base, o) {
  if (o.perItem) return title(id);
  if (base === "Armor" && o.splitArmor) { const hit = ARMOR.find(([, re]) => re.test(id)); return hit ? hit[0] : "Other armor"; }
  if (base === "Tools & weapons") {
    if (o.toolTypes) { const hit = TOOL_TYPES.find(([, re]) => re.test(id)); if (hit) return hit[0]; }
    if (o.meleeRanged) { if (MELEE.test(id)) return "Melee weapons"; if (RANGED.test(id)) return "Ranged weapons"; }
    if (o.toolsWeapons) return MELEE.test(id) || RANGED.test(id) || COMBAT.test(id) ? "Weapons" : "Tools";
    return base;
  }
  // Only for building-type groups: food like cooked_salmon and cooked_cod stays together (the owner).
  if (o.similarNames && SIMILAR_GROUPS.has(base)) {
    // Group by the item's base word: white_wool and red_wool -> "Wool", oak_stairs and
    // stone_stairs -> "Stairs". One-word items (diamond, stick) stay in their group.
    const words = id.split("_").filter(w => w && !FILLER.has(w));
    if (words.length > 1) return title(words[words.length - 1]);
  }
  return base;
}
const SIMILAR_GROUPS = new Set(["Wood", "Glass, wool & dyes", "Dirt, sand & gravel", "Stone & building"]);
const cache = new Map();
function category(name) {
  const id = String(name || "").replace(/^minecraft:/, "");
  if (cache.has(id)) return cache.get(id);
  const hit = RULES.find(([, re]) => re.test(id));
  const c = refine(id, hit ? hit[0] : MISC, options());
  cache.set(id, c);
  return c;
}
module.exports = { category, NAMES, MISC, OPTIONS, DEFAULT_OPTIONS, options, setOptions, useOptions };
