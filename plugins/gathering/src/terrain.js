// Questions about the blocks around the bot: solid, open, dangerous, safe to open up.
const { Vec3 } = require("vec3");
const { isLog, isLeaf } = require("./catalog");
const { isLava, isWater, isTreeBlock } = require("./blockkinds");
const { createCells, WATER, LAVA, UNLOADED } = require("./cells");

const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const LOOSE = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|.*concrete_powder|anvil|chipped_anvil|damaged_anvil|dragon_egg)$/;
const LEAVE_ALONE = /^(chest|trapped_chest|.*copper_chest|ender_chest|barrel|crafting_table|furnace|blast_furnace|smoker|spawner|trial_spawner|vault|beacon|respawn_anchor|sculk_sensor|calibrated_sculk_sensor|sculk_shrieker|.*shulker_box|bedrock|barrier|end_portal_frame|end_portal|nether_portal|reinforced_deepslate|command_block|chain_command_block|repeating_command_block|.*_bed)$/;
const HARMFUL = /^(lava|flowing_lava|fire|soul_fire|magma_block|cactus|sweet_berry_bush|powder_snow|cobweb|campfire|soul_campfire|wither_rose|tripwire|tripwire_hook|pointed_dripstone|sculk_sensor|calibrated_sculk_sensor|sculk_shrieker)$/;

function createTerrain(bot) {
  const at = p => bot.blockAt(p, false);
  const look = createCells(bot);
  const isOpen = b => !!b && b.boundingBox === "empty" && !isLava(b);
  const isSolid = b => !!b && b.boundingBox === "block" && !HARMFUL.test(b.name);
  const around = (p, fn) => SIDES.some(([x, y, z]) => fn(at(p.offset(x, y, z)), y));
  const mayBreak = b => !!b && b.diggable !== false && b.hardness !== null && b.hardness >= 0 && !LEAVE_ALONE.test(b.name);

  // How many blocks a body falls that steps into this place: 0 on solid ground or into water,
  // Infinity into lava or where the world isn't loaded.
  function fallFrom(p) {
    for (let d = 0; d < 64; d++) {
      const b = at(p.offset(0, -1 - d, 0));
      if (!b || isLava(b)) return Infinity;
      if (isWater(b)) return 0;
      if (b.boundingBox !== "empty") return d;
    }
    return Infinity;
  }

  const isLoose = b => !!b && LOOSE.test(b.name);
  const over = (p, m) => { const c = bot.entity.position; return Math.abs(c.x - p.x - 0.5) < 0.5 + m && Math.abs(c.z - p.z - 0.5) < 0.5 + m; };
  // Would opening this block bring sand or gravel down on the bot? It falls when what is right below
  // it goes, and also when it already hung in the air and something beside it changes.
  function bringsDown(p) {
    const feet = Math.floor(bot.entity.position.y + 0.01);
    return SIDES.some(([x, y, z]) => {
      if (y < 0) return false;
      const n = p.offset(x, y, z);
      return n.y > feet && over(n, 0.3) && isLoose(at(n)) && (y > 0 || isOpen(at(n.offset(0, -1, 0))));
    });
  }
  // Blocks on their way down in or near the column of p.
  const falling = (p, near = 0.9) => Object.values(bot.entities || {}).some(e => e.name === "falling_block" && e.position && Math.abs(e.position.x - p.x - 0.5) <= near && Math.abs(e.position.z - p.z - 0.5) <= near && e.position.y > p.y - 2);
  // The blocks the bot's head is stuck in. Only whole ones take its breath away.
  function buriedIn() {
    const me = bot.entity.position, out = [];
    for (const x of [-0.24, 0.24]) for (const z of [-0.24, 0.24]) {
      const b = at(new Vec3(Math.floor(me.x + x), Math.floor(me.y + (bot.entity.eyeHeight || 1.62)), Math.floor(me.z + z)));
      if (b?.boundingBox === "block" && !isLeaf(b.name) && !/glass/.test(b.name) && (b.shapes?.length === 1 && b.shapes[0][4] === 1 && b.shapes[0][0] === 0 && b.shapes[0][3] === 1) && !out.some(o => o.position.equals(b.position))) out.push(b);
    }
    return out;
  }

  const isFire = b => !!b && /^(fire|soul_fire)$/.test(b.name);
  return {
    // A fire that a body standing at `p` (an exact position) touches with any part.
    burnsAt: p => [-0.3, 0.3].some(x => [-0.3, 0.3].some(z => [0, 1].some(y => isFire(at(p.offset(x, y, z)))))),
    fireBy: c => [0, 1].some(y => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => isFire(at(c.offset(x, y, z))))),
    isFire,
    // Open to walk into, but it hurts or swallows the bot. (A cobweb only slows it down.)
    harmful: b => !!b && /^(fire|soul_fire|powder_snow|sweet_berry_bush|wither_rose|nether_portal)$/.test(b.name),
    at, look, fallFrom, isLoose, bringsDown, falling, buriedIn, isLava, isWater, isOpen, isSolid, mayBreak,
    // A target may be mined with water next to it, never with lava beside or above it.
    mineable: b => mayBreak(b) && !around(b.position, (n, y) => y >= 0 && isLava(n)),
    // A block that is only in the way: opening it must not let anything in.
    safeToOpen(b) {
      if (!mayBreak(b)) return false;
      const { x, y, z } = b.position, BAD = LAVA | UNLOADED, WORSE = BAD | WATER;
      if ((look(x, y - 1, z) & BAD) || ((look(x, y - 2, z) | look(x, y - 3, z)) & LAVA)) return false;
      return !((look(x, y + 1, z) | look(x + 1, y, z) | look(x - 1, y, z) | look(x, y, z + 1) | look(x, y, z - 1)) & WORSE);
    },
    exposed: p => around(p, n => !!n && n.boundingBox === "empty" && !isLava(n) && !isWater(n)),
    walledIn: p => SIDES.every(([x, y, z]) => at(p.offset(x, y, z))?.name === "bedrock"),
    // Feet and head free, something to stand on, nothing harmful.
    standable(p) {
      const feet = at(p), head = at(p.offset(0, 1, 0)), floor = at(p.offset(0, -1, 0));
      return isOpen(feet) && isOpen(head) && !HARMFUL.test(feet.name) && !HARMFUL.test(head.name) && !isWater(head) && isSolid(floor);
    },
    dry: p => !isWater(at(p)) && !isLava(at(p)),
    // Logs count as trees unless ground lies on top of them or no daylight gets near.
    partOfTree(b) {
      let covered = 0;
      for (let y = 1; y <= 24; y++) {
        const above = at(b.position.offset(0, y, 0));
        if (!above) break;
        if (above.boundingBox === "block" && !isLog(above.name) && !isLeaf(above.name) && ++covered >= 3) return false;
      }
      const light = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].map(([x, y, z]) => bot.blockAt(b.position.offset(x, y, z))).filter(Boolean).map(n => n.skyLight).filter(v => typeof v === "number");
      if (!light.length || light.some(v => v > 0)) return true;
      // All dark next to it. Only believe that if the server sends sky light at all here.
      const top = bot.blockAt(b.position.offset(0, 30, 0));
      return !(top && top.skyLight > 0);
    },
    onTree() {
      const p = bot.entity?.position; if (!p) return false;
      const under = at(p.offset(0, -0.4, 0));
      if (!under || !(isLeaf(under.name) || isLog(under.name))) return false;
      for (let d = 1; d <= 3; d++) { const b = at(p.offset(0, -0.4 - d, 0)); if (b && b.boundingBox === "block" && !isLeaf(b.name) && !isLog(b.name)) return d > 1; }
      return true;
    },
    // Share of the surface within 24 blocks that is water, from a coarse grid.
    waterShare() {
      const me = bot.entity.position.floored(); let wet = 0, seen = 0;
      for (let dx = -24; dx <= 24; dx += 6) for (let dz = -24; dz <= 24; dz += 6) {
        for (let y = me.y + 12; y > me.y - 14; y--) {
          const b = at(new Vec3(me.x + dx, y, me.z + dz));
          if (!b) break;
          if (b.name === "air" || b.name === "cave_air" || b.name === "void_air") continue;
          seen++; if (isWater(b) || b.name === "ice" || b.name === "lily_pad") wet++;
          break;
        }
      }
      return seen ? wet / seen : 0;
    }
  };
}
module.exports = { createTerrain, SIDES, HEADINGS, LOOSE, LEAVE_ALONE, HARMFUL, isTreeBlock };
