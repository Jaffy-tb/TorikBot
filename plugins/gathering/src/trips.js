// Teleport commands and long walks: getting to work and getting home.
const { Vec3 } = require("vec3");
const { sleep, between, across, showPos, ask } = require("./util");

const RTP_GAP_MS = 10000, RTP_COOLDOWN_MS = 21000;
const MOUNTAINS = ["meadow", "cherry_grove", "grove", "snowy_slopes", "jagged_peaks", "frozen_peaks", "stony_peaks", "windswept_hills", "windswept_gravelly_hills", "windswept_forest"];
const AROUND = [[0, 0], ...[20, 40].flatMap(d => [[d, 0], [-d, 0], [0, d], [0, -d]])];
const wantedBiomes = list => new Set(list.flatMap(b => b === "mountain" || b === "mountains" ? MOUNTAINS : [b]));

// Core refuses commands that look like coordinates (nothing is sent, and it doesn't say so here).
const looksLikePlace = cmd => /-?\d+(\.\d+)?[\s,]+-?\d+(\.\d+)?[\s,]+-?\d+/.test(cmd);

function createTrips({ bot, run, cfg, legs, teleport, base, say, memory, lavaNear = () => false, prospect = async () => null, water = { inside: () => false } }) {
  const interrupted = () => run.interrupted();
  const told = new Set();
  function refuse(cmd) {
    if (!looksLikePlace(cmd) || told.has(cmd)) return;
    told.add(cmd); say("a teleport command with coordinates in it may be blocked to keep them out of the chat; use a named home or warp instead", "alert");
  }
  // The ground under a fresh landing has to be loaded before anything else makes sense.
  async function settle() {
    for (let i = 0; i < 40; i++) {
      if (bot.entity?.position && bot.blockAt(bot.entity.position.offset(0, -1, 0)) && bot.entity.onGround !== false) return;
      await run.pause(250);
    }
  }
  function biomesHere() {
    const me = bot.entity.position, found = new Set();
    for (const [x, z] of AROUND) {
      const b = ask(() => bot.blockAt(new Vec3(Math.floor(me.x + x), Math.floor(me.y), Math.floor(me.z + z)))?.biome);
      const name = b?.name || bot.registry?.biomes?.[b?.id]?.name;
      if (name) found.add(String(name).replace(/^minecraft:/, ""));
    }
    return found;
  }

  // A bot in water sinks, and one that sinks never stands still: the command wouldn't even be sent,
  // and it would come up for air again and again. So ashore first. Where there is no shore, it stays at the
  // surface meanwhile: core sends the command from there once the bot is afloat (rc.138 on).
  let wetFails = 0, noUse = null;   // noUse: the home command was sent here and changed nothing
  async function pause(ms) { return floating(() => run.pause(ms)); }
  // While something else waits, a bot in water stays at the surface.
  async function floating(wait) { const stop = water.inside() ? water.keepUp() : null; try { return await wait(); } finally { stop?.(); } }
  const dry = async quick => { if (water.inside() && !quick) await water.steady(wetFails); return !water.inside(); };
  async function still(cmd, waitMs, quick = false, off = () => false) {
    const wet = water.inside(); let moved = false;
    try {
      await dry(quick);
      moved = await floating(() => teleport.teleportStill(bot, cmd, { waitMs, minDistance: 32, interrupted: () => off() || interrupted(), say }));
    } finally { if (wet && water.inside() && !moved) wetFails++; else wetFails = 0; }
    return moved;
  }

  // One random teleport. True when it moved the bot at least 32 blocks.
  // quick: in danger, so don't stand there longer than the teleport itself takes.
  async function random({ quick = false } = {}) {
    const gap = () => RTP_GAP_MS - (Date.now() - (memory.lastRtp || 0));
    await dry(quick);
    if (gap() > 0) await pause(gap());
    refuse(cfg.rtpCommand);
    const before = memory.lastRtp, asked = memory.lastRtp = Date.now();
    // Standing still for it must not outlast an interruption: under water every second counts.
    let off = false, moved;
    try { moved = await run.race(still(cfg.rtpCommand, (cfg.teleportWaitSeconds + (quick ? 6 : 20)) * 1000, true, () => off)); }
    finally { off = true; }
    // Broken off before the command can have gone out: that one doesn't count as used.
    if (!moved && Date.now() - asked < 400) memory.lastRtp = before;
    run.check();
    if (moved) await settle();
    return moved;
  }

  const cooledDown = async () => { const left = RTP_COOLDOWN_MS - (Date.now() - memory.lastRtp); if (left > 0) await pause(left); };

  const trips = {
    random, settle, still, justUsed: () => Date.now() - (memory.lastRtp || 0) < RTP_COOLDOWN_MS, biomesHere,
    async toWorkByTeleport(outOfTime = () => false) {
      const wanted = wantedBiomes(cfg.biomes);
      for (let tries = 1; ; tries++) {
        if (!(await random())) {
          say(`${cfg.rtpCommand} had no effect, the bot is still where it was; next try in half a minute`, "alert");
          // No teleport out of this water and no land to swim to: home is dry, and the command may work there.
          if (wetFails >= 3 && cfg.homeMethod === "command" && cfg.homeCommand && await trips.home()) { wetFails = 0; continue; }
          for (let i = 0; i < 30; i++) { if (outOfTime()) return false; await pause(1000); }
          continue;
        }
        // Next to lava is no place to start from, whatever grows there. Not for ever, though.
        if (cfg.avoidDanger && tries <= 5 && lavaNear()) {
          say("landed next to lava; teleporting on", "info");
          await cooledDown(); continue;
        }
        if (!wanted.size) return true;
        // prospect() says whether there is ore to be seen: that counts for more than the name of
        // the place. It knows nothing (null) for other jobs, or where the server hides ore.
        // More of the world keeps coming in while the command cools down, so look again until then.
        const good = async () => {
          const ore = await prospect(); if (ore !== null) return ore;
          const here = biomesHere(); return !here.size || [...here].some(b => wanted.has(b));
        };
        if (await good()) return true;
        while (Date.now() - memory.lastRtp < RTP_COOLDOWN_MS) { await run.pause(5000); if (await good()) return true; }
        if (tries % 10 === 0) say(`${tries} teleports and none of the wanted biomes yet; still trying`, "info");
        await cooledDown();
      }
    },
    async toSpot(p, range = 1) {
      if (p.y === null || p.y === undefined ? across(p, bot.entity.position) <= range + 1 : between(p, bot.entity.position) <= range + 1) return;
      await legs.walkFar(p, { range });
    },

    // Get home. True when the bot is there. Being moved is not proof: only the home spot, a
    // known dump chest or the remembered landing are (or landing in one place twice).
    async home() {
      if (base.isHome() === true) return true;
      const spot = cfg.homePosition;
      const walkToSpot = async () => {
        try { await legs.walkFar(spot, { range: 2, kind: "home" }); return true; }
        catch (e) { run.rethrow(e); say(`couldn't walk to the home spot: ${e.message}`, "info"); return base.isHome() === true; }
      };
      if (cfg.homeMethod === "walk" || !cfg.homeCommand) return spot ? walkToSpot() : false;
      refuse(cfg.homeCommand);
      let earlier = null;
      for (let tries = 1; tries <= 3; tries++) {
        const from = bot.entity.position.clone();
        await dry(false);
        const moved = await floating(() => teleport.homeStill(bot, {
          homeCommand: cfg.homeCommand, rtpCommand: cfg.rtpCommand, waitMs: (cfg.teleportWaitSeconds + 15) * 1000,
          interrupted, say, settle, arrived: () => base.isHome() === true
        }));
        run.check();
        const landed = bot.entity.position.clone(), verdict = base.isHome();
        if (verdict === true) { base.landed = moved ? landed : null; return true; }
        if (moved && between(from, landed) >= 8) {
          if (verdict === null || (earlier && between(earlier, landed) <= 8)) { base.landed = landed; return true; }
          earlier = landed;
          if (spot && between(landed, spot) <= 300 && await walkToSpot()) return true;
          say(`${cfg.homeCommand} ended at a place that doesn't look like home (try ${tries} of 3)`, "info");
        } else if (spot && await walkToSpot()) return true;
        await run.pause(3000);
      }
      return false;
    },
    // Home already, but not at a spot it can unload from: to where it usually arrives. Nothing when it stands right there.
    async afresh() {
      if (!trips.freshStart()) return;
      if (trips.onFoot()) { try { await legs.walkFar(cfg.homePosition, { range: 2, kind: "home" }); } catch (e) { run.rethrow(e); say(`couldn't walk to the home spot: ${e.message}`, "info"); } return; }
      const from = bot.entity.position.clone();
      await dry(false);
      // Only this command: with no luck it is still at home, and a random teleport would take it away from there.
      await floating(() => teleport.teleportStill(bot, cfg.homeCommand, { waitMs: (cfg.teleportWaitSeconds + 15) * 1000, minDistance: 4, interrupted, say }));
      run.check();
      if (between(from, bot.entity.position) <= 4) { noUse = { from, until: Date.now() + 9 * 60000 }; return; }
      await settle(); if (base.isHome() === true) base.landed = bot.entity.position.clone();
    },
    // What it would use for that, or null when there is nothing or it stands there already.
    freshStart() {
      const usual = cfg.homePosition || base.usual(); if (usual && between(usual, bot.entity.position) <= 1.5) return null;
      if (noUse && Date.now() < noUse.until && between(noUse.from, bot.entity.position) <= 1.5) return null;
      return trips.onFoot() ? (cfg.homePosition ? "walking to the home spot" : null) : cfg.homeCommand;
    },
    // It walks home, so what it needs for the way back it has to take along (job.js).
    onFoot: () => cfg.homeMethod === "walk" || !cfg.homeCommand || !!teleport.missing?.(bot, cfg.homeCommand),
    showWhere: () => showPos(bot.entity?.position), sleep
  };
  return trips;
}
module.exports = { createTrips, wantedBiomes };
