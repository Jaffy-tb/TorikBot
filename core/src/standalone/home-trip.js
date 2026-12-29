// Going home to drop items off, for when the Drop inventory plugin isn't used: the home command,
// then the nearest chests that take items (Your chests, or the storage plugin's Drop-Off chests).
// Same calls as Drop inventory's TorikBotShared.homeDump. Food, tools, armor and what the bot's
// job keeps stay with the bot.
const { homeStill } = require("../shared/teleport");
const { walker, GEAR, isPlainFood } = require("../shared/hands");
const { CONTAINERS } = require("../shared/trade/chests");
const NEAR = 128;

function create({ db, goals, shared, config, chests = require("../shared/trade/chests"), home = homeStill }) {
  function spots() {
    const st = shared().storage;
    if (st?.putChests) return st.putChests();
    try { return db.prepare("SELECT x,y,z FROM chests WHERE role='dropoff' AND enabled=1").all(); } catch { return []; }
  }
  const away = (bot, p) => Math.hypot(p.x - bot.entity.position.x, p.y - bot.entity.position.y, p.z - bot.entity.position.z);
  const chestsNear = (bot, r) => spots().filter(p => away(bot, p) <= r).filter(p => { const b = bot.blockAt?.(new (require("vec3").Vec3)(p.x, p.y, p.z)); return !b || CONTAINERS.includes(b.name); })
    .sort((a, b) => (a.pri || 0) - (b.pri || 0) || away(bot, a) - away(bot, b));
  const keeps = (id, bot, i) => GEAR.test(i.name) || isPlainFood(bot, i) || Object.values(shared().jobs || {}).some(j => { try { return j.has(id) && j.keep?.(i, id); } catch { return false; } });

  async function dumpHere(bot, { dump, say = () => {}, check = () => {}, walk = walker(bot) }) {
    const slotOf = i => i.slot, todo = () => bot.inventory.items().filter(i => dump(i, slotOf(i))), count = () => todo().reduce((n, i) => n + i.count, 0);
    const start = count(), problems = [];
    if (!start) return { stored: 0, left: 0, message: "Nothing to put away" };
    const list = chestsNear(bot, NEAR);
    if (!list.length) throw new Error(`no chest to put items into within ${NEAR} blocks. Pick one on the Your chests page`);
    for (const p of list) {
      check(); if (!count()) break;
      try {
        await chests.useChest(bot, p, { goals, walk, say, label: `chest at ${chests.fmt(p)}` }, async w => {
          for (let s = w.inventoryStart; s < w.inventoryEnd; s++) {
            const it = w.slots[s]; if (!it || !dump(it, s - w.inventoryStart + 9)) continue;
            check(); await bot.clickWindow(s, 0, 1); await require("../bot/speed").wait(bot, "click", 120);
          }
          await require("../shared/trade/inventory").sync(bot, w);
        });
      } catch (e) { check(); problems.push(e.message); }
    }
    const left = count(), stored = start - left;
    if (!stored) throw new Error(problems.slice(0, 2).join("; ") || "the chests are full");
    return { stored, left, message: `Put ${stored} items away${left ? `; ${left} didn't fit${problems.length ? ` (${problems[0]})` : ""}` : ""}` };
  }
  async function run(id, bot, reason = "", { dump = null, travel = false } = {}) {
    if (!bot?.entity) throw new Error("the bot is not in the world");
    if (bot.torikAlone?.()) throw new Error("this bot is on its own and doesn't use the chests");
    const put = (i, slot) => dump?.(i, slot) || !keeps(id, bot, i);
    if (!travel && !bot.inventory.items().some(i => put(i, i.slot))) return { stored: 0, left: 0, message: "Nothing to put away" };
    if (!spots().length) throw new Error("no chest to put items into is set. Pick one on the Your chests page");
    if (!chestsNear(bot, NEAR).length) {
      const cmd = config().homeCommand;
      if (!cmd) throw new Error(`the chests are more than ${NEAR} blocks away and no home command is set (Your chests page)`);
      const there = await home(bot, { homeCommand: cmd, waitMs: 25000, arrived: () => chestsNear(bot, NEAR).length > 0 });
      if (!there) throw new Error(`${cmd} didn't move the bot`);
      if (!chestsNear(bot, NEAR).length) throw new Error(`${cmd} landed more than ${NEAR} blocks from the chests on the Your chests page`);
    }
    return dumpHere(bot, { dump: put });
  }
  return { basic: true, supportsDump: true, namedChest: () => null, autoWhenFull: () => config().homeWhenFull && spots().length > 0, run, dumpHere, chestsNear };
}
module.exports = { create };
