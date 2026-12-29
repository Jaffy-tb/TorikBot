// Which tool for which block, and which tools a job needs.
const { stacks, rank } = require("./pack");
const { isLog, isOre } = require("./catalog");
const { ask } = require("./util");

const KIND = /_(pickaxe|axe|shovel|hoe)$/;

function createTools({ bot, enchants }) {
  const listOf = item => enchants?.of ? ask(() => enchants.of(bot, item), []) : ask(() => (Array.isArray(item.enchants) ? item.enchants : []), []);
  const level = (item, name) => listOf(item).find(e => e.name === name)?.lvl || 0;
  const fortune = item => level(item, "fortune"), silk = item => level(item, "silk_touch") > 0;
  const harvests = (block, type) => !block.harvestTools || !!block.harvestTools[type];
  const timeWith = (block, item) => ask(() => block.digTime(item ? item.type : null, false, false, false, listOf(item), bot.entity?.effects || {}), Infinity);

  return {
    level, fortune, silk, harvests,
    carried: kind => stacks(bot).filter(i => i.name.endsWith(`_${kind}`)),
    // The stack to hold for this block. { item (null = bare hand), ok (false = nothing carried can harvest it) }
    forBlock(block) {
      const tools = stacks(bot).filter(i => KIND.test(i.name) || /^shears$|_sword$/.test(i.name));
      const able = tools.filter(i => harvests(block, i.type));
      if (block.harvestTools && !able.length) return { item: null, ok: false };
      if (block.hardness === 0) return { item: bot.heldItem && KIND.test(bot.heldItem.name) ? bot.heldItem : null, ok: true, any: true };
      if (isOre(block.name)) {
        able.sort((a, b) => silk(a) - silk(b) || fortune(b) - fortune(a) || timeWith(block, a) - timeWith(block, b));
        return { item: able[0] || null, ok: true };
      }
      let best = null, bestTime = block.harvestTools ? Infinity : timeWith(block, null);
      for (const t of able) { const ms = timeWith(block, t); if (ms < bestTime || (ms === bestTime && best && rank(t.name) < rank(best.name))) { best = t; bestTime = ms; } }
      return { item: best || (block.harvestTools ? able[0] : null), ok: true };
    },
    // Tools the job's blocks call for: [{ kind, fits(itemName), ore }]
    needs(target) {
      const reg = bot.registry, blocks = target.blocks.map(n => reg.blocksByName[n]).filter(Boolean), out = [];
      // Blocks that give nothing without the right kind of tool (snow wants a shovel, rock a pickaxe).
      for (const kind of ["pickaxe", "shovel"]) {
        const strict = blocks.filter(b => b.harvestTools && Object.keys(b.harvestTools).some(t => reg.items[t]?.name.endsWith(`_${kind}`)));
        if (strict.length) out.push({ kind, ore: strict.some(b => isOre(b.name)), fits: n => { const id = reg.itemsByName[n]?.id; return id !== undefined && strict.every(b => b.harvestTools[id]); } });
      }
      if (blocks.some(b => isLog(b.name))) out.push({ kind: "axe", fits: () => true });
      if (!out.some(n => n.kind === "shovel") && blocks.some(b => /shovel/.test(b.material || ""))) out.push({ kind: "shovel", fits: () => true });
      return out;
    },
    // The simplest tool that would do for this block, for people to read: "stone pickaxe".
    simplest(block) {
      const names = Object.keys(block.harvestTools || {}).map(t => bot.registry.items[t]?.name).filter(Boolean), grade = n => { const i = ["wooden_", "stone_", "iron_", "diamond_", "netherite_"].findIndex(g => n.startsWith(g)); return i < 0 ? 9 : i; };
      return (names.sort((a, b) => grade(a) - grade(b))[0] || "tool").replace(/_/g, " ");
    },
    // Can the bot get anything at all out of these blocks with what it carries?
    canWork(target) { return target.blocks.some(n => { const b = bot.registry.blocksByName[n]; return b && (!b.harvestTools || stacks(bot).some(i => b.harvestTools[i.type])); }); },
    missing(target) { return this.needs(target).filter(n => !this.carried(n.kind).some(i => n.fits(i.name))); },
    rank
  };
}
module.exports = { createTools };
