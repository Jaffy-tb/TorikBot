// The storage bot as the smelting bot. It runs inside a "smelt_cycle" task on its own
// queue and uses the storage plugin's verified clicks (TorikBotShared.storage).
const { openFurnace } = require("./furnace-open");
const REPLAN = ["DUMP_REPLAN", "NO_CLICK", "REPLAN"];

function storageOps({ ctx, S, cfg, log }) {
  const bot = ctx.bot.getBot();
  if (!bot?.entity) throw new Error("The storage bot is not in the world");
  if (S.hasHold()) throw new Error("A storage transfer is unresolved; recover it on the Task Queue page first");
  const cancel = ctx.cancellation;
  const C = S.clicks();
  const plain = i => S.plainItem(i, bot.registry);
  const soft = (e, w) => REPLAN.includes(e.code) && !w.selectedItem && bot.currentWindow === w;
  return {
    bot, botId: ctx.bots.storageBotId(), kind: "storage", S,
    check: () => cancel.check(), sleep: ms => cancel.sleep(ms), isCancel: e => e instanceof cancel.CancelledError,
    fp: i => C.fp(i),
    async prepare() {
      await S.prepare(bot);   // hunger check and plain food in the hand before opening anything
      cancel.check();
      if (S.hasCargo(bot)) {
        const r = await S.returnInventory(bot, () => {});
        if (r.remaining) throw new Error(`the bot couldn't empty its inventory first: ${r.message}`);
      }
    },
    withdraw: (name, count, opts) => S.withdraw(bot, name, count, opts),
    async openFurnace(f) {
      const w = await openFurnace(bot, f, { navigate: ctx.navigation.navigate, goals: ctx.bot.goals, selectSafeHand: S.selectSafeHand, check: () => cancel.check(), log });
      await cancel.sleep(300);
      C.assertWindow(bot, w);
      return {
        w,
        // Smelted items out (shift-click: straight into the bot's inventory).
        async takeOutput() {
          const got = {};
          for (let tries = 0; tries < 5 && w.slots[2]; tries++) {
            const out = w.slots[2];
            try { const n = await C.shiftPickup(bot, w, 2); got[out.name] = (got[out.name] || 0) + n; if (!n) break; }
            catch (e) { if (e instanceof cancel.CancelledError) throw e; if (soft(e, w)) { if (e.ignored) break; continue; } throw e; }
          }
          return got;
        },
        // Put n plain `name` from the bot's inventory into furnace slot 0 (input) or 1 (fuel).
        async put(slot, name, n) {
          let put = 0;
          for (const s of C.playerSlots(w)) {
            if (put >= n) break;
            const it = w.slots[s];
            if (!it || it.name !== name || !plain(it)) continue;
            if (w.slots[slot] && C.fp(w.slots[slot]) !== C.fp(it)) continue;
            const k = Math.min(n - put, it.count);
            try { await C.moveSlots(bot, w, s, [slot], k, C.fp(it)); put += k; }
            catch (e) { if (e instanceof cancel.CancelledError) throw e; if (soft(e, w)) { log("warn", `Furnace slot ${slot}: ${e.message}`); break; } throw e; }
          }
          return put;
        },
        stuck: () => !!(w.selectedItem || bot.inventory?.selectedItem),
        async close() { if (C.canCloseWindow(bot, w)) { try { await C.closeWindow(bot, w); } catch {} } }
      };
    },
    // Everything but keep(item, slot) into the dumpchest; storage takes what doesn't fit.
    async deposit(keep) {
      const r = await S.depositToDropoff(bot, { chestName: cfg.dumpChestName, keep });
      if (r.left) { log("warn", `${r.left} items didn't fit in ${r.chest}; putting them into storage instead`); await S.returnInventory(bot, () => {}); }
      return r;
    },
    async fallback() { await S.returnInventory(bot, () => {}); },
    live: () => !!bot.entity,
    windowOpen: () => !!(bot.currentWindow || bot.inventory?.selectedItem)
  };
}
module.exports = { storageOps };
