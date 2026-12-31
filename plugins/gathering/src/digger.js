// Breaking one block: the right tool in hand, and waiting for the server's word that it is gone.
const { Vec3 } = require("vec3");
const { sleep, Interrupt } = require("./util");
const { heldByOther } = require("./hold");

const REACH = 4.4, SAFE_FALL = 3;
const OFF_MINUTES = [10, 20, 40, 60];
function createDigger({ bot, run, cfg, speed, tools, handling, terrain, guarded = () => false, eating = () => false, stats, say, log = () => {}, now = Date.now }) {
  let unanswered = 0, offUntil = 0, offTimes = 0;
  const eye = () => bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const inReach = p => eye().distanceTo(p.offset(0.5, 0.5, 0.5)) <= REACH;
  // Is this the block that holds the bot up, with a fall below it that hurts? (Three blocks are free.)
  function overDrop(pos, me = bot.entity.position) {
    const y = Math.floor(me.y - 0.01); if (pos.y !== y) return false;
    let mine = false;
    for (const x of [-0.3, 0.3]) for (const z of [-0.3, 0.3]) {
      const c = new Vec3(Math.floor(me.x + x), y, Math.floor(me.z + z));
      if (c.equals(pos)) mine = true; else if (terrain.at(c)?.boundingBox === "block") return false;
    }
    return mine && terrain.fallFrom(pos) + 1 > SAFE_FALL;
  }
  // Six silent breaks in a row: the server isn't answering (a restart, a waiting room), so
  // stop asking for a while instead of digging everything twice.
  function wantsProof() {
    if (!cfg.noGhostBlocks || !bot._client?.on) return false;
    if (offUntil && now() >= offUntil) { offUntil = 0; unanswered = 0; log("info", "checking again that the server confirms broken blocks"); }
    return !offUntil;
  }

  // The game library clears the block locally as soon as the dig time is over. The server
  // answers a finished dig with an acknowledgement, and with the old block if it disagrees.
  // Resolves "gone", "back" (it's still there) or "silent".
  function verdict(pos, name) {
    return new Promise(resolve => {
      const c = bot._client; let timer;
      const done = v => { clearTimeout(timer); c.removeListener("block_change", changed); c.removeListener("acknowledge_player_digging", acked); resolve(v); };
      const look = () => { const b = terrain.at(pos); return b && b.name === name ? "back" : "gone"; };
      const changed = p => { const l = p?.location; if (l && l.x === pos.x && l.y === pos.y && l.z === pos.z) setImmediate(() => done(look())); };
      const acked = () => setImmediate(() => done(look()));
      c.on("block_change", changed); c.on("acknowledge_player_digging", acked);
      timer = setTimeout(() => done(look() === "back" ? "back" : "silent"), Math.max(1500, speed.delay(bot, "verify", 1500)));
    });
  }

  // "mined", "gone" (nothing there any more), "far", "notool" or "failed"
  // anyway: also when sand or gravel comes down on the bot, because it is in it already.
  async function breakAt(pos, { anyway = false } = {}) {
    run.check();
    const block = terrain.at(pos);
    if (!block || /^(air|cave_air|void_air|water|flowing_water|bubble_column|lava)$/.test(block.name)) return "gone";
    if (!inReach(pos)) return "far";
    if (!terrain.mayBreak(block) || guarded(pos)) return "failed";
    const pick = tools.forBlock(block);
    if (!pick.ok) return "notool";
    // A tool in the hand now would spoil the bite it is taking. Not when sand buries it or its air runs out.
    for (let i = 0; i < 60 && !anyway && !((bot.oxygenLevel ?? 20) < 15) && eating(); i++) await run.pause(50);
    if (!pick.any && !(await run.race(handling.hold(pick.item)))) {
      if (pick.item) { await run.pause(300); return "failed"; }   // never fall back to a fist
    }
    // Breaking a block in mid-air takes five times as long: land first.
    for (let i = 0; i < 16 && bot.entity.onGround === false && !bot.entity.isInWater; i++) await run.pause(50);
    if (!inReach(pos)) return "far";
    if (overDrop(pos) || (!anyway && terrain.bringsDown(pos))) return "failed";
    const state = block.stateId;
    try {
      const proof = wantsProof();
      const expected = Number(bot.digTime?.(block)) || 3000;
      if (expected > 120000) return "failed";
      await run.race(Promise.race([bot.dig(block, true), sleep(expected + 6000).then(() => { throw new Error("the dig never finished"); })]));
      if (!proof) { stats.mined++; return "mined"; }
      const answer = await run.race(verdict(pos, block.name));
      if (answer === "gone") { unanswered = 0; offTimes = 0; stats.mined++; return "mined"; }
      stats.ghosts++;
      if (answer === "silent") {
        speed.report?.(bot, "ghost", `${block.name} was never confirmed`);
        // Put the block back in the bot's own picture of the world, so it is tried again.
        try { if (state !== undefined) await bot.world?.setBlockStateId?.(pos, state); } catch {}
        if (++unanswered >= 6) {
          const minutes = OFF_MINUTES[Math.min(offTimes++, OFF_MINUTES.length - 1)];
          offUntil = now() + minutes * 60000;
          say(`the server doesn't confirm broken blocks; carrying on without that check for ${minutes} minutes`, "alert");
        }
      }
      return "failed";
    } catch (e) {
      if (!heldByOther(bot)) try { bot.stopDigging?.(); } catch {}
      if (e instanceof Interrupt) throw e;
      speed.report?.(bot, "dig-failed", e.message);
      return "failed";
    }
  }
  return { breakAt, inReach, overDrop, eye, REACH };
}
module.exports = { createDigger };
