// What the user's words mean in blocks, and game facts about those blocks. Everything comes
// from the connected bot's own game data, so it follows the server's version.
const ALIASES = {
  netherite: ["ancient_debris"], debris: ["ancient_debris"], scrap: ["ancient_debris"], netherite_scrap: ["ancient_debris"],
  quartz: ["nether_quartz_ore"],
  lapis_lazuli: "lapis",
  cobble: ["stone", "cobblestone"], cobblestone: ["stone", "cobblestone"], stone: ["stone", "cobblestone"],
  cobbled_deepslate: ["deepslate", "cobbled_deepslate"]
};
const ANY_TREE = new Set(["wood", "woods", "log", "logs", "tree", "trees"]);
const SHORT_NAMES = [...ANY_TREE, ...Object.keys(ALIASES), "diamond", "iron", "gold", "coal", "copper", "redstone", "lapis", "emerald"];

// Where ores occur: lowest, highest, best level.
const LEVELS = {
  diamond_ore: [-64, 16, -58], redstone_ore: [-64, 16, -58], lapis_ore: [-64, 64, -2], gold_ore: [-64, 32, -16],
  iron_ore: [-64, 72, 16], copper_ore: [-16, 112, 48], coal_ore: [0, 192, 96], emerald_ore: [-16, 256, 100],
  obsidian: [-64, -40, -53],   // a level above the lava lakes: it lies at their edges
  ancient_debris: [8, 119, 15], nether_quartz_ore: [10, 117, 64], nether_gold_ore: [10, 117, 64]
};
// What a layer of the world is made of: below the highest level there is nothing but that, so digging down always finds it.
const LAYERS = { deepslate: { high: 7, best: -4 } };
const layerOf = n => LAYERS[n.replace(/^cobbled_/, "")] || null;
// What only grows or lies in the Nether. (Gold is in both worlds, and basalt under a geode is too little to count on.)
const NETHER_ONLY = /^(nether_quartz_ore|nether_gold_ore|ancient_debris|glowstone|netherrack|soul_sand|soul_soil|basalt|blackstone|gilded_blackstone|magma_block|shroomlight|nether_wart|nether_wart_block|nether_sprouts|(crimson|warped)_(stem|hyphae|fungus|roots|nylium)|warped_wart_block|(weeping|twisting)_vines(_plant)?|nether_bricks|nether_brick_fence)$/;
const worldOf = blocks => blocks.length > 0 && blocks.every(n => NETHER_ONLY.test(n)) ? "the_nether" : null;
const isLog = n => (/_log$/.test(n) || n === "crimson_stem" || n === "warped_stem") && !n.startsWith("stripped_");
const isLeaf = n => /_leaves$/.test(n) || n === "nether_wart_block" || n === "warped_wart_block";
const PLANT = /^(sugar_cane|bamboo|bamboo_sapling|cactus|kelp|kelp_plant|melon|pumpkin|wheat|carrots|potatoes|beetroots|sweet_berry_bush|cocoa|nether_wart|torchflower_crop|pitcher_crop)$/;
const isOre = n => /_ore$/.test(n) || n === "ancient_debris";
const levelOf = n => LEVELS[n] || LEVELS[n.replace(/^deepslate_/, "")] || null;

const dropIds = block => (block.drops || []).map(d => typeof d === "object" && d ? d.drop?.id ?? d.drop ?? d.id : d).filter(d => typeof d === "number");
const dropIndex = new WeakMap();   // registry -> item name -> block names that drop it
function blocksDropping(registry, item) {
  let index = dropIndex.get(registry);
  if (!index) {
    index = new Map();
    for (const b of registry.blocksArray || Object.values(registry.blocksByName)) {
      if (b.diggable === false || b.hardness === null || b.hardness < 0) continue;
      for (const id of dropIds(b)) {
        const name = registry.items[id]?.name; if (!name) continue;
        if (!index.has(name)) index.set(name, []);
        index.get(name).push(b.name);
      }
    }
    dropIndex.set(registry, index);
  }
  return index.get(item) || [];
}
const canGather = (registry, item) => blocksDropping(registry, String(item).replace(/^minecraft:/, "")).length > 0;

function blocksFor(registry, word) {
  const has = n => !!registry.blocksByName[n];
  let alias = ALIASES[word];
  if (ANY_TREE.has(word)) return Object.keys(registry.blocksByName).filter(isLog);
  if (typeof alias === "string") { word = alias; alias = null; }
  if (alias) return alias.filter(has);
  if (has(word)) return [word, ...(/_ore$/.test(word) && !word.startsWith("deepslate_") ? [`deepslate_${word}`] : [])].filter(has);
  const ores = [`${word}_ore`, `deepslate_${word}_ore`, `nether_${word}_ore`].filter(has);
  if (ores.length) return ores;
  const wood = [`${word}_log`, `${word}_stem`].filter(has);
  if (wood.length) return wood.slice(0, 1);
  return registry.itemsByName[word] ? blocksDropping(registry, word) : [];
}

// words -> everything the work needs to know about them:
//   blocks/ids: what to mine · items: names worth picking up · unknown: readable complaints
//   world: "the_nether" when none of it is found anywhere else
//   band: { low, high, best } for ores · layer: { high, best } for deepslate · trees, plants: how to go about it
const resolved = new WeakMap();
function resolve(registry, words) {
  let mine = resolved.get(registry);
  if (!mine) resolved.set(registry, mine = new Map());
  const cacheKey = words.join("|");
  if (mine.has(cacheKey)) return mine.get(cacheKey);
  const blocks = new Set(), unknown = [];
  for (const w of words) {
    const found = blocksFor(registry, w);
    if (!found.length) unknown.push(`"${w}" is not known: use a block, an item a block drops, or a short name like diamond, wood or cobble`);
    for (const b of found) blocks.add(b);
  }
  const list = [...blocks], ids = new Set(), items = new Set();
  for (const n of list) {
    const b = registry.blocksByName[n];
    ids.add(b.id);
    if (registry.itemsByName[n]) items.add(n);
    for (const d of dropIds(b)) if (registry.items[d]) items.add(registry.items[d].name);
  }
  const levels = list.map(levelOf);
  const band = list.length && levels.every(Boolean)
    ? { low: Math.min(...levels.map(l => l[0])), high: Math.max(...levels.map(l => l[1])), best: Math.min(...levels.map(l => l[2])) } : null;
  const layer = !band && list.length && list.every(layerOf) ? layerOf(list[0]) : null;
  const out = { words: [...words], blocks: list, ids, items, unknown, band, layer, world: worldOf(list), trees: list.some(isLog), plants: list.length > 0 && list.every(n => PLANT.test(n)) };
  if (mine.size > 200) mine.clear();
  mine.set(cacheKey, out);
  return out;
}

// Item names a block turns into when it is mined; silk: the block itself comes along.
function dropsOf(registry, name, silk = false) {
  const b = registry.blocksByName[name], out = b ? dropIds(b).map(id => registry.items[id]?.name).filter(Boolean) : [];
  if ((silk || !out.length) && registry.itemsByName[name]) out.push(name);
  return out;
}

module.exports = { resolve, dropsOf, canGather, blocksDropping, SHORT_NAMES, isLog, isLeaf, isOre, PLANT };
