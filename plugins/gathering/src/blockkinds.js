// The few things about a block that planning and digging ask all the time, as bits.
const { isLog, isLeaf } = require("./catalog");
const WET = /^(water|flowing_water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/;
const WATER = 1, LAVA = 2, TREE = 4, UNLOADED = 8;

const isLava = b => !!b && /lava/.test(b.name);
const isWater = b => !!b && (WET.test(b.name) || (b._properties?.waterlogged ?? false) === true);
const isTreeBlock = name => isLog(name) || isLeaf(name);
const judge = b => (isWater(b) ? WATER : 0) | (isLava(b) ? LAVA : 0) | (isTreeBlock(b.name) ? TREE : 0);
module.exports = { WATER, LAVA, TREE, UNLOADED, isLava, isWater, isTreeBlock, judge };
