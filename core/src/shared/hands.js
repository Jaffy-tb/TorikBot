// Walking with retries and holding something harmless before opening a block. Shared by
// the crafting, smelting and autoeat plugins (core/src/shared, via ctx.lib).
const speed = require("../bot/speed");
const { plain } = require("./clicks");
const { walkLimit } = require("./walk-limit");
const wait = ms => new Promise(r => setTimeout(r, ms));
// Tools, armour and the like: holding them while clicking a chest does nothing.
const GEAR = /(_pickaxe|_axe|_shovel|_hoe|_sword|_spear|_helmet|_chestplate|_leggings|_boots)$|^(shears|flint_and_steel|bow|crossbow|trident|mace|shield|elytra|totem_of_undying|fishing_rod|turtle_helmet|brush|enchanted_book)$/;
const isPlainFood = (bot, it) => !!it && !!bot.registry?.foodsByName?.[it.name] && plain(it);

// Walk with the pathfinder; a path something else stopped is retried twice.
// walker(bot)(goal, description, ms = 60000)
function walker(bot) {
  return async (goal, description, ms = 60000) => {
    if (!bot.pathfinder) throw new Error("no pathfinder");
    const limit = walkLimit(bot, ms);
    for (let attempt = 1; ; attempt++) {
      try { await limit.race(bot.pathfinder.goto(goal)); return; }
      catch (e) { if (attempt >= 3 || limit.left() <= 0 || !/stopped|goal was changed/i.test(e.message)) throw e; await wait(1000); }
      finally { try { bot.pathfinder.setGoal(null); bot.clearControlStates(); } catch {} }
    }
  };
}

// Before opening anything: hold plain food, an empty hand or a tool (the owner's custom items run
// actions when used on blocks). Else any plain item. isFood(bot, item) can replace the check.
async function holdSafe(bot, { isFood = isPlainFood } = {}) {
  const slots = bot.inventory?.slots; if (!slots || typeof bot.setQuickBarSlot !== "function") return;
  const ok = i => !i || isFood(bot, i) || GEAR.test(i.name);
  if (ok(slots[36 + bot.quickBarSlot])) return;
  const q = [...Array(9).keys()].find(q => !slots[36 + q]) ?? [...Array(9).keys()].find(q => ok(slots[36 + q])) ?? [...Array(9).keys()].find(q => plain(slots[36 + q]));
  if (q === undefined) throw new Error("nothing safe to hold while opening a chest (every hotbar item has a custom name or lore)");
  bot.setQuickBarSlot(q); await speed.wait(bot, "click", 150);
}
module.exports = { walker, holdSafe, GEAR, isPlainFood };
