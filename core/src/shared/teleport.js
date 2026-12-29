// Teleports with a warm-up (a test server): /home is cancelled if the bot moves, gets
// pushed by water or is hit while it waits. So: stop every movement, wait until the bot
// stands still on the ground, send the command, and keep still until it lands. If /home
// doesn't go through, /rtp first (out of the water or fight), settle, then /home again.
// Shared by the gathering, autoeat, inventory-drop and mobfarm plugins (core/src/shared).
const { heldByOther } = require("./walk-limit");
const speed = require("../bot/speed");
const wait = ms => new Promise(r => setTimeout(r, ms));
const { send, missing, worldOf } = require("./commands");
const halt = bot => { try { bot.pathfinder?.setGoal(null); } catch {} try { bot.clearControlStates?.(); } catch {} };

// Wait (up to maxMs) until the bot is on the ground, not in water and not moving for 1 s.
async function standStill(bot, { maxMs = 8000, interrupted = () => false } = {}) {
  halt(bot);
  const end = Date.now() + maxMs; let calm = 0;
  while (Date.now() < end && bot.entity) {
    if (interrupted()) return false;
    const v = bot.entity.velocity || { x: 0, z: 0 };
    const still = bot.entity.onGround !== false && Math.abs(v.x || 0) < 0.01 && Math.abs(v.z || 0) < 0.01 && !bot.entity.isInWater;
    calm = still ? calm + 1 : 0;
    if (calm >= 4) return true;
    await wait(250);
  }
  return false;
}

// Send cmd while standing still and wait for the teleport. True if the bot moved >= minDistance.
// While Combat & safety holds the bot (running away, getting gear) a job's command waits: a
// gathering job that woke up would /rtp the bot away from the kits chest, and standing still for
// it would stop the holder's own walk. Held during the warm-up: false, the job tries again.
async function teleportStill(bot, cmd, { waitMs = 25000, minDistance = 8, interrupted = () => false, say = () => {} } = {}) {
  if (!cmd) return false;
  while (heldByOther(bot) && bot.entity && !interrupted()) await wait(500);
  const calm = await standStill(bot, { interrupted });
  if (interrupted() || !bot.entity) return false;
  if (!calm) say(`couldn't stand fully still before ${cmd} (${bot.entity.isInWater ? "in water" : "still moving"}); trying anyway`, "alert");
  const from = bot.entity.position.clone(), world = worldOf(bot);
  bot.torikNoCommands?.delete(cmd.trim().split(/\s+/)[0].toLowerCase()); send(bot, cmd);
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    if (!bot.entity || interrupted() || heldByOther(bot) || missing(bot, cmd)) return false;   // the last: the server has no such command
    halt(bot);   // never move during the warm-up
    // Another world counts as moved too: its spot can have nearly the same numbers.
    if (bot.entity.position.distanceTo(from) >= minDistance || worldOf(bot) !== world) { await wait(Math.max(600, speed.delay(bot, "wait", 1500))); return true; }
    await wait(250);
  }
  return false;
}

// /home, and if it doesn't go through: /rtp, stand still, /home again.
// arrived(): already home by other signs (a late teleport on a laggy server lands after the wait).
// Jobs go "home" to reach the chests. A bot whose saved home is somewhere else (at a build it works
// on) has bot.torikToStorage(opts) -> true when it got to the chests another way; that is used then.
// A server without /home (or that doesn't let this bot use it): it walks, when home is in this world
// and not too far. Then no /rtp either: that would only take it further away.
// own: the caller means the bot's saved home itself, wherever that is.
async function homeStill(bot, { homeCommand, rtpCommand, waitMs, interrupted = () => false, say = () => {}, settle = async () => {}, arrived = () => false, own = false }) {
  if (!own && bot.torikAlone?.()) { if (!bot.torikStorage?.()) return arrived(); own = true; }   // the chests of a crew with its own storage stand where its home is
  if (!own && typeof bot.torikToStorage === "function") {
    if (arrived()) return true;
    const there = await bot.torikToStorage({ interrupted, say }); if (there) await settle(); return there;
  }
  const onFoot = () => walkHome(bot, { interrupted, say, settle, arrived });
  if (missing(bot, homeCommand)) return onFoot();
  say(`Going home: ${homeCommand} (standing still for the teleport)`, "info");
  const from = bot.entity?.position?.clone?.();
  if (await teleportStill(bot, homeCommand, { waitMs, interrupted, say })) { await settle(); return true; }
  if (interrupted()) return false;
  if (missing(bot, homeCommand)) return onFoot();
  if (heldByOther(bot)) { while (heldByOther(bot) && bot.entity && !interrupted()) await wait(500); return arrived(); }
  // Lag: give a late teleport 10 more seconds before trying anything else.
  for (let i = 0; i < 40 && bot.entity && !interrupted(); i++) {
    if (arrived() || (from && bot.entity.position.distanceTo(from) >= 8)) { say(`${homeCommand} went through late (server lag?)`, "info"); await settle(); return true; }
    halt(bot); await wait(250);
  }
  if (arrived()) return true;
  if (interrupted() || !rtpCommand) return false;
  say(`${homeCommand} didn't go through (the teleport is cancelled if the bot moves, is in water or gets hit); doing ${rtpCommand} first, then ${homeCommand} again`, "alert");
  if (!await teleportStill(bot, rtpCommand, { waitMs, minDistance: 32, interrupted, say })) {
    if (!interrupted()) say(`${rtpCommand} didn't go through either`, "alert");
    return false;
  }
  await settle();
  say(`${homeCommand} again from where ${rtpCommand} landed`, "info");
  if (await teleportStill(bot, homeCommand, { waitMs, interrupted, say })) { await settle(); return true; }
  return false;
}
async function walkHome(bot, { interrupted = () => false, say = () => {}, settle = async () => {}, arrived = () => false, limit } = {}) {
  if (arrived()) return true;
  const { homeOf, ownHome } = require("./home"), own = ownHome(bot), here = worldOf(bot);
  // Without a world noted for it, a home is taken to be in the overworld, where nearly all are.
  const spot = (own?.dimension || "overworld") === (here || "overworld") ? homeOf(bot) : null;
  if (!spot) { say("this server has no home command for the bot, and it can't walk home from here", "alert"); return false; }
  say("this server has no home command for the bot, so it walks home", "info");
  const r = await require("./hike").hike(bot, spot, { interrupted, limit }); if (interrupted() || !bot.entity) return false;
  if (!r.ok && !arrived()) { say(`couldn't walk home: ${r.why}`, "alert"); return false; }
  await settle(); return true;
}
module.exports = { walkHome, send, missing, standStill, teleportStill, homeStill, worldOf };
