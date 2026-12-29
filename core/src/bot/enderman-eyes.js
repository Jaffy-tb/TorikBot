// An enderman attacks whoever looks it in the eye, from up to 64 blocks away, and a bot that stands idle
// keeps looking wherever it looked last. So a bot with nothing to do looks at its feet while an enderman is
// around. A bot with a job, a walk, an open window or a plugin holding it is left alone: that looks where
// it has to.
const DOWN = -Math.PI / 2, REACH = 64, EVERY_MS = 1000;

const hasJob = (jobs, id) => Object.values(jobs || {}).some(j => { try { return !!j?.has?.(id); } catch { return false; } });
function idle(bot) {
  if (!bot.entity?.position || bot.targetDigBlock || bot.currentWindow || bot.usingHeldItem || bot.torikHold) return false;
  if (bot.pathfinder?.goal || bot.pathfinder?.isMoving?.()) return false;   // isMoving also while it flies
  return !["forward", "back", "left", "right", "jump"].some(k => bot.controlState?.[k]);
}
const near = bot => Object.values(bot.entities || {}).some(e => e?.name === "enderman" && e.position && e.position.distanceTo(bot.entity.position) <= REACH);

// True when it turned the head.
async function lookAway(bot, id, jobs = globalThis.TorikBotShared?.jobs) {
  if (!idle(bot) || bot.entity.pitch <= DOWN + 0.05 || !near(bot) || hasJob(jobs, id)) return false;
  await bot.look(bot.entity.yaw, DOWN, true);
  return true;
}
function install(bot, id, { everyMs = EVERY_MS } = {}) {
  const timer = setInterval(() => { lookAway(bot, id).catch(() => {}); }, everyMs); timer.unref?.();
  bot.once("end", () => clearInterval(timer));
}
module.exports = { install, lookAway, idle, DOWN };
