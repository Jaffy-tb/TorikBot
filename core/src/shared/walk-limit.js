// A time limit on a walk that stands still while Combat & safety holds the bot (hiding from a
// trace, running away, getting its gear back): the walk itself waits then, and "walking took too
// long" had a job carry on thousands of blocks from its chest (kits, 2026-12-24).
// const limit = walkLimit(bot, ms); await limit.race(bot.pathfinder.goto(goal)); limit.left()
// The holder's own walks (combat 1.9.3 sets bot.torikHoldMine) do count.
const heldByOther = bot => { if (!bot.torikHold) return false; try { return !bot.torikHoldMine?.(); } catch { return true; } };
function walkLimit(bot, ms, message = "walking took too long") {
  let left = ms, at = Date.now();
  const count = () => { const n = Date.now(); if (!heldByOther(bot)) left -= n - at; at = n; return left; };
  // At least a second for each try, as a retry right at the end always had.
  const race = promise => {
    let t; if (count() < 1000) left = 1000;
    return Promise.race([promise, new Promise((_, rej) => {
      const tick = () => { if (count() <= 0) rej(new Error(message)); else t = setTimeout(tick, Math.min(1000, Math.max(1, left))); };
      t = setTimeout(tick, Math.min(1000, Math.max(1, left)));
    })]).finally(() => clearTimeout(t));
  };
  return { race, left: count };
}
module.exports = { walkLimit, heldByOther };
