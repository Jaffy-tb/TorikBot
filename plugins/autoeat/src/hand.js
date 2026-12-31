// Get a food into the hand without the cursor. Behind a version translator the pick-up and
// put-down clicks of Mineflayer's equip() often go missing; a number-key swap works.
const { pace, report } = require("./core-lib");
const FIRST = 36, SIZE = 9;   // window slots of the hotbar
const GEAR = /_(pickaxe|axe|shovel|hoe|sword|spear)$|^(bow|crossbow|trident|mace|shield|fishing_rod)$/;
const pause = ms => new Promise(r => setTimeout(r, ms));
const same = (a, b) => !!a && !!b && a.name === b.name && a.count === b.count;

// The hotbar place a food may take: an empty one, else rather not one with a tool or weapon.
function freePlace(bot) {
  const bar = bot.inventory.slots.slice(FIRST, FIRST + SIZE), others = [...bar.keys()].filter(i => i !== bot.quickBarSlot);
  const empty = bar.findIndex(it => !it);
  if (empty >= 0) return empty;
  return others.find(i => !GEAR.test(bar[i].name)) ?? (bot.quickBarSlot + 1) % SIZE;
}

// Hold `item` (a live inventory item). Resolves to the hotbar place that was selected before.
async function toHand(bot, item) {
  const before = bot.quickBarSlot, slots = bot.inventory.slots;
  let place = item.slot - FIRST;
  if (place < 0 || place >= SIZE) {
    if (bot.currentWindow) throw new Error("a container is open");
    place = freePlace(bot);
    const from = item.slot, wanted = { name: item.name, count: item.count };
    const arrived = () => same(slots[FIRST + place], wanted) && !(same(slots[from], wanted) && slots[from] === item);
    await bot.clickWindow(from, place, 2);
    await pace(bot, "verify", 350);   // a server that refuses the click sends the real slots again
    for (const end = Date.now() + 1200; !arrived() && Date.now() < end;) await pause(50);
    report(bot, arrived() ? "click-ok" : "click-ignored", `${item.name} to the hotbar`);
    if (!arrived()) throw new Error(`the server didn't move ${item.name} to the hotbar`);
  }
  // Compared with what is selected now: a job may have picked a tool since.
  if (place !== bot.quickBarSlot) { bot.setQuickBarSlot(place); await pace(bot, "click", 80); }
  return before;
}
module.exports = { toHand };
