// Runs one fishing mode on one bot connection.
//   auto: cast, wait for the bite, reel in, repeat.
//   afk:  run the warp command, find water, cast once, and let the server's own AFK
//         fishing take over. Casts again after a reconnect, a death, being moved
//         away from the spot, or when the rod is no longer in hand.
const { tossJunk, junkIn } = require("./junk");
const { findFishingSpot, walkTo, pickCastTarget, castAndCheck, equipRod, aimAt, catchOne, isRod, bobberNear, wait } = require("./fisher");
const speedDelay = (bot, kind, ms) => { try { return require("./core-lib").delay(bot, kind, ms); } catch { return ms; } };   // bot speed (Settings → General)

function createRunner({ bot, id = null, mode, config, online, notify, log, goals, homeDump = () => globalThis.TorikBotShared?.homeDump, random = Math.random, settleMs = 3000, pause = () => speedDelay(bot, "wait", 600 + random() * 1400), walkOptions = {} }) {
  let active = false, timer = null, busy = false, lastNote = "", retryAt = 0, lastBobberCheck = Date.now();
  // Sleeps that end early when fishing is stopped.
  const naps = new Set();
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms); function done() { clearTimeout(t); naps.delete(done); res(); } naps.add(done); });
  const state = { mode, status: "starting", detail: "", catches: 0, junkTossed: 0, homeTrips: 0, spot: null, since: Date.now() };
  let tripWanted = null;
  // Callers waiting for the requested trip to finish (Drop inventory's "Dump all bots").
  let waiters = [];
  const settle = result => { const w = waiters; waiters = []; for (const done of w) done(result); };
  const full = () => bot.inventory.emptySlotCount?.() === 0;
  const autoTrip = () => !!homeDump()?.autoWhenFull?.();
  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}${detail ? ": " + detail : ""}`;
    if (kind && note !== lastNote) { lastNote = note; notify(detailText(), kind); }
  }
  const detailText = () => `Fishing (${mode === "afk" ? "AFK" : "auto"}): ${state.detail || state.status}`;
  const fmt = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;

  // Find open water, walk to a dry block next to it with a clear view, and return
  // { water, stand }. Every step is written to the bot's console. Tries up to 3 spots.
  async function goToWater() {
    const radius = config().searchRadius, tried = [];
    for (let attempt = 1; attempt <= 3 && active; attempt++) {
      const spot = findFishingSpot(bot, radius, { skip: tried, random });
      if (spot.reason) throw Object.assign(new Error(spot.reason), { noWater: true });
      const dist = bot.entity.position.distanceTo(spot.stand.offset(0.5, 0, 0.5));
      notify(`Fishing: found open water at ${fmt(spot.water)} (${spot.openCount} open water blocks in range, picked 1 of ${spot.choices} shore spots). ${dist < 1 ? "Already standing next to it." : `Walking to ${fmt(spot.stand)}, ${Math.round(dist)} blocks away.`}`, "info");
      set("walking", `walking to water at ${fmt(spot.water)}`);
      try {
        await walkTo(bot, goals, spot.stand, config().walkTimeoutSeconds * 1000, { ...walkOptions, onStuck: n => notify(`Fishing: stuck on the way to ${fmt(spot.stand)}, hopping back and trying again (${n})`, "alert") });
        notify(`Fishing: standing at ${fmt(bot.entity.position)}, next to the water`, "info");
        await nap(pause());   // a short, human-ish pause before casting
        return spot;
      }
      catch (e) { tried.push(spot.stand); notify(`Fishing: couldn't walk to ${fmt(spot.stand)} (${e.message})${attempt < 3 ? ", trying another spot" : ""}`, "alert"); }
    }
    throw new Error("couldn't reach any spot next to the water");
  }

  // Throw junk-list items toward the water. Only between casts / checks.
  async function clearJunk(water) {
    const list = config().junkItems || [];
    if (!list.length || !bot.entity) return;
    try { const n = await tossJunk(bot, list, water); if (n) { state.junkTossed += n; log("info", `Fishing: tossed ${n} junk item${n > 1 ? "s" : ""}`); } }
    catch (e) { log("warn", `Fishing: couldn't toss junk: ${e.message}`); }
  }

  // Home trip (Drop inventory plugin): go home, put the catch in the storage network's
  // Drop-Off chest (the rod and junk stay), then come back. Returns where the bot was
  // fishing, or null if the trip didn't happen.
  let lastTrip = null;
  async function doTrip(reason) {
    const h = homeDump();
    lastTrip = null;
    if (!h) { set("paused", `${reason}, but home trips need the Drop inventory plugin`, "alert"); return null; }
    const back = bot.entity.position.clone();
    set("going home", `${reason}: going home to dump the catch`, "info");
    try { lastTrip = await h.run(id, bot, reason); state.homeTrips++; return back; }
    catch (e) { lastTrip = { ok: false, message: e.message }; set("paused", `home trip failed: ${e.message}`, "alert"); return null; }
  }
  async function walkBack(back) {
    const d = bot.entity.position.distanceTo(back);
    if (d <= 3) return;
    if (d > 300) { notify(`Fishing: home is ${Math.round(d)} blocks from where it was fishing, too far to walk back; looking for water near here instead`, "alert"); return; }
    set("walking", `walking back to ${fmt(back)} (${Math.round(d)} blocks)`, "info");
    try { await walkTo(bot, goals, back.floored(), Math.max(60000, d * 1500), walkOptions); }
    catch (e) { notify(`Fishing: couldn't walk back to ${fmt(back)} (${e.message}); looking for water near here`, "alert"); }
  }
  // Ask for a home trip. The promise resolves with { ok, message, left } once the bot has
  // dumped and is on its way back to fishing (or the trip failed, or fishing stopped).
  const requestTrip = (reason = "you asked it to") => {
    const p = new Promise(res => waiters.push(res));
    tripWanted = reason; if (mode === "afk") setTimeout(afkCheck, 0);
    return p;
  };
  const tripResult = back => back ? { ok: true, message: lastTrip?.message || "dumped", left: lastTrip?.left || 0 } : { ok: false, message: lastTrip?.message || state.detail || "the home trip failed" };

  async function autoLoop(back = null) {
    let spot = null, target = null;
    // Resumed by the controller after a request: walk back to where it was fishing first.
    if (back && online()) { try { await walkBack(back); } catch (e) { log("warn", `Fishing: couldn't walk back: ${e.message}`); } }
    while (active) {
      try {
        if (!online()) { set("waiting", "waiting for the bot to be in game"); await nap(2000); continue; }
        if (tripWanted || full()) {
          if (!tripWanted && target) await clearJunk(target);   // junk goes first: it doesn't count
          if (tripWanted || (full() && autoTrip())) {
            const why = tripWanted || "inventory is full"; tripWanted = null;
            const back = await doTrip(why);
            if (!active) break;
            if (back) { settle(tripResult(back)); await walkBack(back); spot = null; target = null; continue; }
            settle(tripResult(null));
            await nap(60000); continue;
          }
          if (full()) { set("paused", "inventory is full, waiting for space", "alert"); await nap(15000); continue; }
        }
        if (!spot || bot.entity.position.distanceTo(spot.stand.offset(0.5, 0, 0.5)) > 2) { spot = await goToWater(); target = null; }
        target = target || pickCastTarget(bot, spot.water, random);
        await equipRod(bot);
        await aimAt(bot, target, random);
        if (state.status !== "fishing") set("fishing", `fishing at ${fmt(target)}`, "info");
        const had = bag();
        if (await catchOne(bot, config().biteTimeoutSeconds * 1000)) { state.catches++; landed(had); await nap(speedDelay(bot, "wait", 400)); await clearJunk(target); }
        else target = null;   // no bite: the line may have missed the water, aim somewhere else
        await nap(speedDelay(bot, "wait", 700));
      } catch (e) {
        if (!active) break;
        if (/no fishing rod/i.test(e.message)) { set("paused", "no fishing rod in the inventory", "alert"); await nap(15000); }
        else if (e.noWater) { set("paused", `${e.message}; looking again in 30s`, "alert"); await nap(30000); }
        else { spot = null; set("retrying", e.message, "alert"); await nap(5000); }
      }
    }
  }

  // What it caught, for the Progress page: whatever there is more of a moment later.
  const bag = () => { const m = new Map(); for (const i of bot.inventory?.items?.() || []) m.set(i.name, (m.get(i.name) || 0) + i.count); return m; };
  function landed(had) {
    const tally = globalThis.TorikBotShared?.tally; if (!tally) return;
    const t = setTimeout(() => { const more = [...bag()].filter(([name, n]) => n > (had.get(name) || 0)); if (more.length) for (const [name, n] of more) tally(id, "caught", name, n - (had.get(name) || 0)); else tally(id, "caught", ""); }, 1200); t.unref?.();
  }

  async function cast(warp, reason) {
    if (busy || !active) return;
    busy = true;
    try {
      const cfg = config();
      if (warp) {
        set("warping", `${reason ? reason + ", " : ""}running ${cfg.warpCommand}`);
        bot.chat(cfg.warpCommand);
        await nap(cfg.warpWaitSeconds * 1000);
        try { await Promise.race([bot.waitForChunksToLoad?.(), nap(10000)]); } catch {}
        if (!active) return;
      }
      let spot = state.spot && !warp && bot.entity.position.distanceTo(state.spot.pos) <= 2 ? state.spot : null;
      let landed = null;
      for (let attempt = 1; attempt <= 3 && active; attempt++) {
        if (!spot) { const s = await goToWater(); spot = { pos: bot.entity.position.clone(), water: s.water }; }
        if (!active) return;
        await equipRod(bot);
        const target = pickCastTarget(bot, spot.water, random);
        await aimAt(bot, target, random);
        const result = await castAndCheck(bot, { settleMs });
        if (result.ok) {
          const b = result.bobber.position;
          state.spot = { pos: bot.entity.position.clone(), water: target };
          set("afk", `line is in the water at ${fmt(b)}${reason ? " (" + reason + ")" : ""}; the server fishes from here`, "info");
          log("info", `AFK fishing: bobber in the water at ${fmt(b)}${reason ? " (" + reason + ")" : ""}`);
          return;
        }
        landed = result.reason;
        notify(`Fishing: cast ${attempt} of 3 failed: ${result.reason}`, "alert");
        if (result.landed) { try { bot.activateItem(); } catch {} await nap(Math.min(800, settleMs)); }   // reel the line back in
        if (attempt >= 2) spot = null;   // try a different shore spot
      }
      throw new Error(`couldn't get the line into the water (${landed})`);
    } catch (e) {
      state.spot = null; retryAt = Date.now() + config().checkSeconds * 1000;
      set("paused", `${/no fishing rod/i.test(e.message) ? "no fishing rod in the inventory" : e.message}; trying again in ${config().checkSeconds}s`, "alert");
      log("warn", `AFK fishing failed: ${e.message}`);
    } finally { busy = false; }
  }

  function afkCheck() {
    if (!active || busy) return;
    if (!online()) { set("waiting", "waiting for the bot to be in game"); return; }
    const cfg = config(), spot = state.spot;
    if (!spot && !tripWanted) return Date.now() >= retryAt ? cast(true) : undefined;
    if (spot && !tripWanted && bot.entity.position.distanceTo(spot.pos) > 10) return cast(true, "moved away from the fishing spot");
    // Junk first (it doesn't count toward a full inventory), then a home trip if needed.
    if (spot && (cfg.junkItems || []).length && junkIn(bot, cfg.junkItems).length) { busy = true; clearJunk(spot.water).finally(() => { busy = false; }); return; }
    if (tripWanted || (full() && autoTrip())) {
      const why = tripWanted || "inventory is full"; tripWanted = null; busy = true;
      (async () => {
        let back = null;
        try { back = await doTrip(why); } finally { busy = false; settle(tripResult(back)); }
        state.spot = null;
        if (back && active) await cast(true, "back from the home trip");
        else retryAt = Date.now() + 60000;
      })().catch(e => log("warn", `Fishing: home trip: ${e.message}`));
      return;
    }
    if (!spot) return;
    if (!isRod(bot.heldItem)) return cast(false, "rod wasn't in hand");
    if (cfg.recastIfNoBobber && Date.now() - lastBobberCheck >= cfg.checkSeconds * 1000) {
      lastBobberCheck = Date.now();
      if (!bobberNear(bot, spot.water, 4)) return cast(false, "line was out of the water");
    }
  }

  const onDeath = () => { state.spot = null; };
  const onMoved = () => { if (mode === "afk" && state.spot && !busy) setTimeout(afkCheck, 3000); };
  function start({ back = null } = {}) {
    if (active) return;
    active = true;
    bot.on("death", onDeath); bot.on("forcedMove", onMoved);
    if (mode === "auto") autoLoop(back);
    else { afkCheck(); timer = setInterval(afkCheck, 5000); }
  }
  function stop() {
    active = false; clearInterval(timer);
    for (const done of [...naps]) done();
    bot.removeListener("death", onDeath); bot.removeListener("forcedMove", onMoved);
    // Reel in a line that's still out (activating with no line out would cast instead).
    if (mode === "auto" && bot.entity && bobberNear(bot, bot.entity.position.offset(-0.5, -1, -0.5), 25)) { try { bot.activateItem(); } catch {} }
    set("stopped");
    settle({ ok: false, message: "fishing stopped (or the bot left)" });
  }
  return { start, stop, state, afkCheck, requestTrip };
}
module.exports = { createRunner };
