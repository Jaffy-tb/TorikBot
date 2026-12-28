// Enchantments in the shape the dig-speed code expects: [{ name, lvl }].
// On 26.1 an item's `enchants` is the raw enchantments component ({ enchantments: [{ id,
// level }] }), not a list, and Mineflayer's own bot.digTime() then crashes with
// "enchantments.concat is not a function" for any enchanted tool or helmet, so every dig
// fails. From the gathering plugin (rc.81: a kit box couldn't be broken while gathering was
// paused, because only its running job had the fix); session.js now puts it on every bot. fix(bot) replaces bot.digTime with the same calculation on normalised lists.
function list(bot, raw) {
  let arr = Array.isArray(raw) ? raw : Array.isArray(raw?.enchantments) ? raw.enchantments : Array.isArray(raw?.levels) ? raw.levels : [];
  const reg = bot.registry;
  return arr.map(e => ({ name: String(e.name ?? reg?.enchantments?.[e.id]?.name ?? "").replace(/^minecraft:/, "") || null, lvl: Number(e.lvl ?? e.level ?? 1) }));
}
function of(bot, item) { if (!item) return []; let raw; try { raw = item.enchants; } catch { raw = null; } return list(bot, raw); }

function fix(bot) {
  if (typeof bot.digTime !== "function" || bot.digTime.__torikEnch) return () => {};
  const original = bot.digTime;
  const digTime = function (block) {
    const held = bot.heldItem, helmet = bot.inventory?.slots?.[5];
    const enchantments = of(bot, held).concat(of(bot, helmet));
    const eye = bot.entity?.position && bot.blockAt(bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0));
    // minecraft-data 26.1 gives many ores a material like "incorrect_for_wooden_tool" whose
    // speed table has no pickaxes, so a diamond pickaxe counts as a fist (7 s per diamond).
    // Use the pickaxe table for those when the held tool can harvest the block, plus 10%
    // and 100 ms of margin so the server never thinks the dig was too fast.
    let b = block, margin = false;
    const mats = bot.registry?.materials;
    if (held && mats && /^incorrect_for_/.test(block.material || "") && block.harvestTools?.[held.type] && mats["mineable/pickaxe"]?.[held.type]) {
      b = Object.create(block, { material: { value: "mineable/pickaxe" } }); margin = true;
    }
    const t = b.digTime(held ? held.type : null, bot.game?.gameMode === "creative", ["water", "flowing_water"].includes(eye?.name), !bot.entity.onGround, enchantments, bot.entity.effects || {});
    return margin ? Math.ceil(t * 1.1 + 100) : t;
  };
  digTime.__torikEnch = true;
  bot.digTime = digTime;
  return () => { if (bot.digTime === digTime) bot.digTime = original; };
}

module.exports = { fix, of, list };
