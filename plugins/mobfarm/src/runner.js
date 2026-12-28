// Runs the mob farm on one bot connection:
//   stand at the AFK spot (walk back, or the return command when it's far away), with
//   Combat's Kill Aura forced on there; when the inventory is full: sell, then throw the
//   rest away at the spot, or take it home (Drop inventory's home dump) and come back.
const items = require("./items");
const spotLib = require("./core-lib")("spot");
const fmt = spotLib.fmt;
const OWNER = "mobfarm";

function createRunner({ bot, id, config, online, notify, log = () => {}, goals,
  shared = () => globalThis.TorikBotShared || {}, napScale = 1 }) {
  let active = false, tripWanted = null, flushWanted = false, waiters = [], lastNote = "";
  const naps = new Set();
  const nap = ms => new Promise(res => { const t = setTimeout(done, ms * napScale); function done() { clearTimeout(t); naps.delete(done); rests.delete(done); res(); } naps.add(done); });
  // The main loop's waits: a home trip request ends these early (not the waits inside a step).
  const rests = new Set();
  const rest = ms => { const p = nap(ms); rests.add([...naps].pop()); return p; };
  const state = { status: "starting", detail: "", sells: 0, sold: 0, discarded: 0, homeTrips: 0, since: Date.now(), lastFull: null };
  const settle = r => { const w = waiters; waiters = []; for (const done of w) done(r); };

  function set(status, detail = "", kind) {
    state.status = status; state.detail = detail;
    const note = `${status}: ${detail}`;
    if (kind && note !== lastNote) { lastNote = note; notify(`Mob farm: ${detail || status}`, kind); }
  }

  // Combat's Kill Aura: on at the spot (also inside Safe-at-home range), no Defend chases
  // that would pull the bot off the spot. Cleared for home trips and when stopped.
  let auraOn = false;
  function aura(on) {
    const c = shared().combat;
    if (!c?.setOverride) return false;
    if (on && config().killAura) { c.setOverride(id, OWNER, { killAura: true, auraDefend: false }); auraOn = true; }
    else if (auraOn || !on) { c.clearOverride?.(id, OWNER); auraOn = false; }
    return true;
  }

  // Getting back to the AFK spot: core's shared spot keeper (core rc.43, also used by the XP farm).
  const keeper = spotLib.keeper(bot, { goals, nap, interrupted: () => !active,
    status: (st, detail, kind) => set(st, detail, kind), tell: (text, kind) => notify(`Mob farm: ${text}`, kind) });
  const withName = c => ({ ...c, spotName: "the AFK spot" });
  const atSpot = c => keeper.atSpot(c);
  const goToSpot = (c, why) => keeper.goTo(withName(c), why);

  // Home trip through Drop inventory (same rules as gathering: dumpchest only; tools,
  // weapons, armour, food and the keep list stay), then back to the spot.
  async function homeTrip(reason) {
    const h = shared().homeDump;
    if (!h?.run) { set("paused", `${reason}, but home trips need the Drop inventory plugin`, "alert"); return { ok: false, message: "the Drop inventory plugin isn't on" }; }
    aura(false);
    set("going home", `${reason}: going home to dump`, "info");
    try {
      const r = await h.run(id, bot, reason);
      state.homeTrips++;
      return { ok: true, message: r?.message || "dumped", left: r?.left || 0 };
    } catch (e) {
      set("paused", `home trip failed: ${e.message}`, "alert");
      return { ok: false, message: e.message };
    }
  }

  async function whenFull(c) {
    const keep = items.keeper(bot, c);
    state.lastFull = Date.now();
    if (c.whenFull === "home") return { trip: "inventory is full" };
    if (c.sellCommand) {
      set("selling", `inventory is full: ${c.sellCommand}`);
      const r = await items.sell(bot, c, keep, { nap });
      state.sells++; state.sold += r.sold;
      notify(`Mob farm: ${c.sellCommand} took ${r.sold} of ${r.before} items${r.after ? `; ${r.after} weren't sold` : ""}`, "info");
      log("info", `Mob farm: sold ${r.sold} items, ${r.after} left`);
    }
    if (!items.leftovers(bot, keep).length) return {};
    if (c.whenFull === "sellHome") return { trip: "inventory is full after selling" };
    set("discarding", `getting rid of ${items.count(items.leftovers(bot, keep))} unsold items (${c.discardMethod === "container" ? `into the block at ${fmt(c.discardSpot)}` : c.discardDirection === "spot" ? `thrown at ${fmt(c.discardSpot)}` : `thrown ${c.discardDirection}`})`);
    // Kill Aura off while clicking, so its weapon swaps don't collide with the drops.
    aura(false);
    try { const n = await items.discard(bot, c, keep); state.discarded += n; log("info", `Mob farm: discarded ${n} items`); }
    catch (e) { notify(`Mob farm: couldn't get rid of the leftovers: ${e.message}`, "alert"); }
    finally { aura(true); }
    return {};
  }

  async function loop() {
    while (active) {
      try {
        const c = config();
        if (!online()) { aura(false); set("waiting", "waiting for the bot to be in game"); await rest(2000); continue; }
        if (!c.spot) { set("paused", "no AFK spot set", "alert"); await rest(5000); continue; }
        if (shared().combat?.isEscaping?.(id)) { set("waiting", "Combat is escaping from a player"); await rest(2000); continue; }
        if (tripWanted) {
          const why = tripWanted; tripWanted = null;
          const r = await homeTrip(why);
          if (!active) { settle(r); break; }
          settle(r);
          if (!r.ok) { await rest(60000); continue; }
          try { await goToSpot(c, "back from the home trip"); } catch (e) { set("paused", `couldn't get back to the AFK spot: ${e.message}; trying again in 30s`, "alert"); await rest(30000); }
          continue;
        }
        if (!atSpot(c)) {
          aura(false);
          try { await goToSpot(c, "away from the AFK spot"); }
          catch (e) { if (!active) break; set("paused", `couldn't get to the AFK spot: ${e.message}; trying again in 30s`, "alert"); await rest(30000); }
          continue;
        }
        aura(true);
        if (flushWanted || items.isFull(bot, c.freeSlots)) {
          flushWanted = false;
          const r = await whenFull(c);
          if (r.trip) { tripWanted = r.trip; continue; }
          if (items.isFull(bot, c.freeSlots)) { set("paused", "inventory is still full (only kept items left, or the sell/discard didn't work); checking again in 30s", "alert"); await rest(30000); continue; }
        }
        const st = shared().combat?.stats?.(id);
        set("farming", `at ${fmt(c.spot)}${st?.fighting ? `, fighting ${st.lastTarget || "a mob"}` : ""}${shared().combat ? "" : " (the Combat plugin is off: nothing gets killed)"}`, state.status !== "farming" ? "info" : undefined);
        await rest(1000);
      } catch (e) {
        if (!active) break;
        set("retrying", e.message, "alert");
        await rest(5000);
      }
    }
  }

  const onDeath = () => { aura(false); };
  function start() { if (active) return; active = true; bot.on("death", onDeath); loop(); }
  function stop() {
    active = false;
    for (const done of [...naps]) done();
    bot.removeListener("death", onDeath);
    aura(false);
    try { bot.pathfinder?.setGoal(null); } catch {}
    set("stopped");
    settle({ ok: false, message: "mob farm stopped (or the bot left)" });
  }
  // Ask for a home trip. Resolves with { ok, message, left } when it's done.
  function requestTrip(reason = "you asked it to") {
    const p = new Promise(res => waiters.push(res));
    tripWanted = reason;
    for (const done of [...rests]) done();   // wake the main loop now
    return p;
  }
  // "Sell & empty now": do the full-inventory step at once.
  function flush() { flushWanted = true; for (const done of [...rests]) done(); }
  const view = () => ({ ...state, xp: bot.experience ? { level: bot.experience.level, points: bot.experience.points } : null,
    empty: bot.inventory?.emptySlotCount?.() ?? null });
  return { start, stop, requestTrip, flush, state, view, _atSpot: () => atSpot(config()) };
}
module.exports = { createRunner, OWNER };
