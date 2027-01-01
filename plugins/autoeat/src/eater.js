// One bot's auto eat. Every second: hungry (or hurt) -> eat the best allowed food it carries.
// It waits while a container is open, while it is already using an item and while it is
// breaking a block, so it never fights a job over the hand at a bad moment. Out of food and
// hungry -> trip(): get food (see index.js foodTrip for how jobs are paused and resumed).
const food = require("./food");
const hand = require("./hand");
// Hungry this long with only raw food, because its job keeps it busy or its trip leads to nothing: then raw will do.
const RAW_AFTER_MS = 5 * 60000;
const DYING_AGAIN_MS = 45000;   // a trip that brought nothing: a starving bot looks again after this
// A window or a dig in the way for this long while the bot starves: its job has to wait.
const BLOCKED_MS = 8000;
const wait = ms => new Promise(r => setTimeout(r, ms));

function createEater({ bot, config, enabled, trip = async () => ({}), seize = null, skip = () => null, atRest = () => false, notify = () => {}, log = () => {}, now = Date.now, tripCooldownMs = 180000 }) {
  let eating = null, tripping = false, tripRetryAt = 0, hungryNoted = false, timer = null, deferNoted = false, onlyRawSince = null, rawUntil = 0, blockedSince = null;
  const state = { status: "idle", detail: "", eaten: 0, lastFood: null, trips: 0, lastTrip: null };
  const set = (status, detail = "") => { state.status = status; state.detail = detail; };
  const say = (text, kind = "info") => notify(`Auto eat: ${text}`, kind);

  const cooldown = () => food.dying(bot) ? Math.min(tripCooldownMs, DYING_AGAIN_MS) : tripCooldownMs;
  const rawToo = () => rawUntil > now(), cantCook = () => { rawUntil = now() + tripCooldownMs; };

  // Eat one item. Returns its name, or null when there is nothing (allowed) to eat.
  async function eatOnce({ lowHealth = false, raw = false } = {}) {
    const cfg = config();
    let item = null, before = null;
    // A job can put a tool into the hand just as the food gets there (Gathering, going on to the
    // next block): then once more when that block is done, up to three times.
    for (let tries = 1; ; tries++) {
      item = food.pick(bot, cfg, { lowHealth, raw });
      if (!item) return null;
      if (bot.currentWindow) throw new Error("a container is open");
      try { const was = await hand.toHand(bot, item); before ??= was; }
      catch (e) {
        if (bot.currentWindow) throw e;
        // Fallback: Mineflayer's own equip (cursor clicks).
        log("warn", `Auto eat: ${e.message}; trying a normal equip`);
        await bot.equip(item, "hand");
      }
      if (bot.heldItem?.name === item.name) break;
      if (tries >= 3 || !bot.entity) throw new Error(`couldn't get ${item.name} into the hand`);
      await wait(100);
      for (const end = now() + 2000; bot.targetDigBlock && now() < end;) await wait(50);
    }
    const f0 = bot.food;
    set("eating", item.name);
    let t;
    try { await Promise.race([bot.consume(), new Promise((_, rej) => { t = setTimeout(() => rej(new Error("eating took too long")), 6000); })]); }
    catch (e) {
      // 2026-12-21: on a laggy server Mineflayer's consume() gives up after 2.5 s ("Promise
      // timed out.") while the server still finishes the bite a moment later. a bot
      // died at the zombie grinder with food in its pockets after three of these in a row.
      // Wait a little: if the food bar went up, the bite counted.
      if (!/timed out|too long/i.test(e.message || "")) throw e;
      let ok = false;
      for (let i = 0; i < 25 && bot.entity; i++) { if (bot.food > f0 || food.GOLDEN.has(item.name)) { ok = true; break; } await wait(100); }
      if (!ok) { try { bot.deactivateItem(); } catch {} throw e; }
      log("info", `Auto eat: ${item.name} took a while (laggy server) but counted`);
    }
    finally { clearTimeout(t); }
    for (let i = 0; i < 10 && bot.food <= f0 && !food.GOLDEN.has(item.name); i++) await wait(100);
    state.eaten++; state.lastFood = item.name;
    try { if (before != null && bot.quickBarSlot !== before && !bot.currentWindow) bot.setQuickBarSlot(before); } catch {}
    return item.name;
  }
  // Public: eat now if allowed (other plugins' "eat" calls land here). One at a time.
  // A job that asks for a hurt bot wants it to heal, and that takes 18 food: raw will do then.
  async function eatNow({ lowHealth } = {}) {
    if (!enabled() || !bot.entity) return null;
    if (eating) { try { await eating; } catch {} }
    const cfg = config();
    eating = eatOnce({ lowHealth: lowHealth ?? food.lowHealth(bot, cfg), raw: rawToo() || bot.health < 18 && bot.food < 18 });
    try { return await eating; }
    finally { eating = null; if (state.status === "eating") set("idle", ""); }
  }
  // Eat until the bar is full or nothing is left (max n items).
  async function eatToFull(n = 12) {
    let ate = 0;
    for (let i = 0; i < n && bot.entity && bot.food < 20; i++) {
      let got = null; try { got = await eatNow(); } catch (e) { log("warn", `Auto eat: ${e.message}`); await wait(500); }
      if (!got) break; ate++;
    }
    return ate;
  }
  const hungry = () => Number.isFinite(bot.food) && bot.food <= config().eatAt;
  const outOfFood = () => food.wants(bot, config()) && hungry() && !food.pick(bot, config(), { lowHealth: true, raw: rawToo() });

  async function runTrip(reason) {
    if (tripping) return null;
    tripping = true; state.trips++;
    set("getting food", reason);
    try {
      const r = await trip(reason) || {};
      state.lastTrip = { at: new Date(now()).toISOString(), ...r };
      // Deferred (busy job): look again soon, so it eats as soon as the job is between steps.
      if (r.delegated || r.deferred) { tripRetryAt = now() + (r.deferred ? Math.min(tripCooldownMs, 30000) : cooldown()); set(r.deferred ? "waiting" : "getting food", r.message || ""); if (r.deferred && !deferNoted) { deferNoted = true; say(`hungry and out of food: ${r.message}`, "alert"); } return r; }
      deferNoted = false;
      if (!r.took && !food.count(bot, config())) cantCook();
      await eatToFull();
      if (!r.took && food.count(bot, config()) === 0) { const ms = cooldown(); tripRetryAt = now() + ms; set("no food", r.message || "couldn't get food"); say(`couldn't get food: ${r.message || "no food found"}. Trying again in ${ms < 60000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60000)} minutes`}`, "alert"); }
      else { tripRetryAt = 0; set("idle", r.message || ""); if (r.took && !r.joined) say(r.message, "info"); }
      return r;
    } catch (e) {
      tripRetryAt = now() + cooldown(); cantCook();
      state.lastTrip = { at: new Date(now()).toISOString(), ok: false, message: e.message };
      set("no food", e.message); say(`getting food failed: ${e.message}`, "alert");
      return null;
    } finally { tripping = false; }
  }

  async function tick() {
    if (!bot.entity || eating || tripping) return;
    if (!enabled()) { set("off", ""); return; }
    const why = skip();
    if (why) { set("managed", why); return; }
    const cfg = config();
    if (!food.wants(bot, cfg)) { hungryNoted = false; deferNoted = false; onlyRawSince = null; if (!["no food", "waiting"].includes(state.status) || food.count(bot, cfg)) set("idle", ""); return; }
    // A gathering bot at home waits until it is out again, but it never starves there.
    if (cfg.restAtHome && !food.urgent(bot, cfg) && atRest()) { set("resting", "near home; it eats when it's out again, or here if it gets really hungry or hurt"); return; }
    const inTheWay = !!(bot.currentWindow || bot.usingHeldItem || bot.targetDigBlock);
    if (!inTheWay) blockedSince = null; else blockedSince ??= now();
    if (inTheWay && seize && food.dying(bot) && now() - blockedSince >= BLOCKED_MS) {
      // It dies before its job lets go of the window. The job waits and goes on afterwards.
      blockedSince = null;
      if (food.pick(bot, cfg, { lowHealth: food.lowHealth(bot, cfg), raw: rawToo() })) { await seize(() => eatToFull()); return; }
      if (cfg.tripWhenOut && hungry() && now() >= tripRetryAt) await runTrip(`starving (hunger ${bot.food}/20, health ${Math.round(bot.health)}/20)`);
      return;
    }
    if (inTheWay) { set("waiting", bot.currentWindow ? "a container is open" : bot.targetDigBlock ? "breaking a block" : "using an item"); return; }
    const low = food.lowHealth(bot, cfg);
    if (food.pick(bot, cfg, { lowHealth: low, raw: rawToo() })) {
      try { await eatNow({ lowHealth: low }); } catch (e) { log("warn", `Auto eat: ${e.message}`); set("waiting", e.message); }
      return;
    }
    if (!hungry()) return;   // only hurt, nothing to eat: no trip for that
    if (!hungryNoted) { hungryNoted = true; const raw = food.rawCount(bot, cfg); say(raw ? `hungry (${bot.food}/20) with only raw food (${raw}). It gets cooked food or cooks it, and eats it raw only when that doesn't work` : `hungry (${bot.food}/20) and no allowed food in the inventory`, raw ? "info" : "alert"); }
    if (food.rawCount(bot, cfg)) { onlyRawSince ??= now(); if (now() - onlyRawSince >= RAW_AFTER_MS) { cantCook(); return; } } else onlyRawSince = null;
    if (!cfg.tripWhenOut) { cantCook(); set("no food", "out of food (trips are off)"); return; }
    if (now() < tripRetryAt) return;
    await runTrip(`out of food (hunger ${bot.food}/20)`);
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { tick().catch(e => log("warn", `Auto eat: ${e.message}`)); }, 1000);
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  const view = () => ({ ...state, eating: !!eating, tripping, food: bot.food, health: bot.health, carried: bot.entity ? food.count(bot, config()) : null });
  return { start, stop, tick, eatNow, eatToFull, outOfFood, runTrip, isEating: () => !!eating, isTripping: () => tripping, view, state };
}
module.exports = { createEater };
