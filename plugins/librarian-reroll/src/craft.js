// Lecterns and composters made at a crafting table that stands near the hall. Base building's own way
// (handmade.make) sets a table down on the floor, and the floors of a spawnproof base are slabs.
const { ask } = require("./util");
const FAR = 96;

// hand: TorikBotShared.building.handmade. Everything it takes has to be in the bag. Returns how many were made, null when there is no table.
async function atTable({ bot, lib, goals, run, walk, hand, item, count, log = () => {} }) {
  const id = bot.registry.blocksByName.crafting_table?.id, at = ask(() => bot.findBlocks({ matching: id, maxDistance: FAR, count: 8 }), []) || []; if (!hand?.plan || !at.length) return null;
  const inv = lib("trade").inventory, C = lib("clicks"), open = lib("open"), bag = new Map(), start = inv.countInInventory(bot, item);
  for (const i of bot.inventory.items()) if (i.name !== item && inv.plain(i)) bag.set(i.name, (bag.get(i.name) || 0) + i.count);
  const p = hand.plan(bot.registry, [{ item, count }], bag, { bench: false }); if (p.raw.size || p.cannot.size || p.steps.some(s => s.kind !== "craft")) return null;
  const opts = { check: run.check, log, delayMs: 100 }; let w = null, err = null;
  const close = async () => { if (w) { inv.closeWin(bot, w); w = null; await run.pause(200); } };
  try {
    for (const s of p.steps) {
      const side = s.recipe.small ? 2 : 3, step = { result: s.item, count: s.recipe.count, cells: s.recipe.cells.map(c => ({ slot: 1 + c.y * side + c.x, names: [c.name] })) };
      if (s.recipe.small) { await close(); await run.race(C.craftStep(bot, bot.inventory, step, s.times, { ...opts, gridSlots: [1, 2, 3, 4] })); continue; }
      for (const t of at) { if (w) break; try { await inv.holdSafeItem(bot, { alsoOk: () => true }); w = await run.race(open.openChest(bot, t, { goals, walk, say: () => {}, label: "the crafting table" })); } catch (e) { run.rethrow(e); err = e; } }
      if (!w) throw err || new Error("no crafting table could be opened");
      await run.race(C.craftStep(bot, w, step, s.times, opts));
    }
  } finally { if (w) inv.closeWin(bot, w); }
  await run.pause(300); return inv.countInInventory(bot, item) - start;
}
module.exports = { atTable };
